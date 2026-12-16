// Display wording rules applied to every user-visible string that
// comes from stored data (titles, periods, notes, hidden-item rows,
// the widget), so existing rows and future refreshes render the
// same way without rewriting the stored data:
//
// - Dates read month/day: 12月18日 -> 12/18, 12月18日〜31日 ->
//   12/18〜12/31, 2027年1月11日 -> 2027/1/11 (the year is kept
//   when the stored date carries one).
// - Discount wording reads "off": 40%オフ / 最大50%OFF /
//   実質50%引き / 実質50%引 / 150円引き -> 40%off / 最大50%off /
//   実質50%off / 150円off. Only discount expressions are changed:
//   引き換え, 引き続き, 割引率 and the like stay as written.

interface DateContext {
  month: number;
  day: number;
}

function isValidMonthDay(month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

// One pass over the text. Full dates (2027年1月11日 / 1月11日 /
// 2027/1/11 / 1/11) set the context; an abbreviated day after a
// range or list separator (〜31日, ・13日, 〜31) inherits the
// context month, rolling to the next month when a range end day is
// earlier than the start day (12/28〜3日 -> 12/28〜1/3). A lone
// "31日まで" at the start reads against the edition date when one
// is given. Bare numbers that are counts, prices, percents, or
// times (・2個, 〜15:00, 〜15時) are never read as a day. An
// abbreviated day only counts when it directly follows the
// previous date (nothing but spaces or a weekday between), so an
// address later in the same line (磐田市岩井2026-2, 今之浦4-22-2)
// is never read as a range end.
const DATE_TOKEN_RE =
  /(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日|(\d{4})年(\d{1,2})月(?!\d)|(?:(\d{4})\/)?(\d{1,2})\/(\d{1,2})|([〜～~\-－–—]|から|より|・|、|,|と)\s*(\d{1,2})日|([〜～~\-－–—]|から|より|・|、|,)\s*(\d{1,2})(?![0-9:：時分円%％/月日回個組箱本枚点名円])|^\s*(\d{1,2})日(?=まで|から|オープン|開店|閉店|限定)/g;

export function formatDisplayDates(
  text: string,
  editionDateIso?: string,
): string {
  let context: DateContext | null = null;
  if (editionDateIso) {
    const edition = new Date(`${editionDateIso}T00:00:00`);
    if (!Number.isNaN(edition.getTime())) {
      context = { month: edition.getMonth() + 1, day: edition.getDate() };
    }
  }
  // The edition context only fills a lone leading day; once a real
  // date is seen it takes over, and abbreviated days before any
  // real date (other than the leading one) stay untouched.
  let sawDate = false;
  let lastDateEnd = -1;
  return text.replace(DATE_TOKEN_RE, (match, ...groups: unknown[]) => {
    const g = groups as Array<string | undefined>;
    const [
      jpYear,
      jpMonth,
      jpDay,
      ymYear,
      ymMonth,
      slashYear,
      slashMonth,
      slashDay,
      abbrevSep,
      abbrevDay,
      bareSep,
      bareDay,
      leadingDay,
    ] = g;
    // "12月16日15時" must not read as 12/1615時.
    const offset = g[13] as unknown as number;
    const whole = g[14] as unknown as string;
    const gap = /[0-9]/.test(whole.charAt(offset + match.length)) ? " " : "";
    if (jpMonth !== undefined && jpDay !== undefined) {
      const month = Number(jpMonth);
      const day = Number(jpDay);
      if (!isValidMonthDay(month, day)) return match;
      context = { month, day };
      sawDate = true;
      lastDateEnd = offset + match.length;
      return `${jpYear ? `${jpYear}/${month}/${day}` : `${month}/${day}`}${gap}`;
    }
    if (ymYear !== undefined && ymMonth !== undefined) {
      const month = Number(ymMonth);
      if (month < 1 || month > 12) return match;
      context = { month, day: 1 };
      sawDate = true;
      lastDateEnd = offset + match.length;
      return `${ymYear}/${month}`;
    }
    if (slashMonth !== undefined && slashDay !== undefined) {
      const month = Number(slashMonth);
      const day = Number(slashDay);
      if (!isValidMonthDay(month, day)) return match;
      context = { month, day };
      sawDate = true;
      lastDateEnd = offset + match.length;
      return slashYear ? `${slashYear}/${month}/${day}` : `${month}/${day}`;
    }
    const dayText = abbrevDay ?? bareDay ?? leadingDay;
    if (dayText === undefined) return match;
    const day = Number(dayText);
    if (day < 1 || day > 31) return match;
    if (!sawDate && leadingDay === undefined) return match;
    if (!context) return match;
    if (leadingDay === undefined) {
      const between = whole.slice(lastDateEnd, offset);
      if (!/^[\s（(][^）)]*[）)]$|^[\s]*$/.test(between)) return match;
    }
    const separator = abbrevSep ?? bareSep;
    const isRangeEnd =
      leadingDay !== undefined ||
      (separator !== undefined && /[〜～~\-－–—]|から|より/.test(separator));
    let month = context.month;
    if (isRangeEnd && day < context.day) {
      month = month === 12 ? 1 : month + 1;
    }
    const prefix = match.slice(0, match.length - dayText.length - (abbrevDay !== undefined || leadingDay !== undefined ? 1 : 0));
    context = { month, day };
    sawDate = true;
    lastDateEnd = offset + match.length;
    return `${prefix}${month}/${day}${gap}`;
  });
}

export function formatDisplayWording(text: string): string {
  return text
    .replace(/オフ/g, "off")
    .replace(/(?<![A-Za-z])off(?![A-Za-z])/gi, "off")
    .replace(
      /(\d+(?:\.\d+)?\s*[%％])引き?/g,
      (_match, rate: string) => `${rate.replace(/\s+/g, "")}off`,
    )
    .replace(/([\d,]+円)引き?/g, "$1off")
    .replace(/(\d+割)引き/g, "$1off");
}

/** Dates as month/day and discount wording as "off", for display. */
export function formatDisplayText(
  text: string,
  editionDateIso?: string,
): string {
  return formatDisplayWording(formatDisplayDates(text, editionDateIso));
}
