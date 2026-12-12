UPDATE deal_items SET category = 'sale'
WHERE is_preview = 1
  AND category = 'event'
  AND (title LIKE '%閉店%' OR detail LIKE '%閉店%');
