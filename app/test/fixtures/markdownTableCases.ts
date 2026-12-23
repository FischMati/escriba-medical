const table = (head: string[], rows: string[][], rules = head.map(() => '---')) =>
  [head, rules, ...rows].map(row => `| ${row.join(' | ')} |`).join('\n')

export const longTableCell = ('The release team reviewed the migration plan, confirmed the backup schedule, and assigned a named owner to each customer follow-up. The remaining work is to verify the imported notes, check permissions with the account team, and share the final rollout checklist before the next planning meeting. ').repeat(2).slice(0, 400)
export const longTableId = '9f8e7d6c5b4a403d8e2f1a0b9c8d7e6f0123456789abcdef0123456789aabbccddeeff0011223344'

export const markdownTableCases: {
  name: string; note: string; markdown: string; align: string[]; editable?: boolean
}[] = [
  {
    name: 'Placeholders',
    note: "Kurt’s recommendation: numbers plus placeholders stay right-aligned. I agree. A column still needs at least one actual number.",
    markdown: table(['Plan', 'Amount'], [['Starter', '$12'], ['Pending', '—'], ['Draft', '-'], ['Internal', 'N/A'], ['Trial', 'TBD'], ['Archived', 'n/a'], ['Business', '€1.2k']]),
    align: ['start', 'right'],
  },
  {
    name: 'Only placeholders', note: 'Without a number, placeholders and empty cells keep the default alignment.',
    markdown: table(['Region', 'Amount'], [['North', '—'], ['South', 'N/A'], ['West', ''], ['East', 'TBD']]), align: ['start', 'start'],
  },
  {
    name: 'Units, words and dates',
    note: 'Plain years count as numbers. Units, multipliers, estimates, bounds and ranges stay left: they are labeled or compound values. Versions, IDs, dates, phone numbers and period labels stay left.',
    markdown: table(['Duration', 'Multiplier', 'Estimate', 'Minimum', 'Range', 'Version', 'ID', 'Year', 'Date', 'Phone', 'Period'], [
      ['12 ms', '3x', '~40', '40+', '10–20', '1.2.3', '#123', '2026', '2026-12-08', '+1 (415) 555-0123', 'Q3 2026'],
      ['24 ms', '4x', '~50', '50+', '20–30', '2.0.1', '#456', '2027', '2027-01-15', '+1 (415) 555-0199', 'Q4 2026'],
    ]), align: ['start', 'start', 'start', 'start', 'start', 'start', 'start', 'right', 'start', 'start', 'start'],
  },
  {
    name: 'Numeric-looking identifiers',
    note: 'A heading that names an ID, version, date or phone column prevents inference, even when its values look like ordinary numbers. Explicit Markdown alignment still wins.',
    markdown: table(['Account ID', 'Version', 'Phone', 'Date', 'Quantity'], [['00123', '1.2', '4155550123', '20261208', '12'], ['00456', '2.0', '+14155550199', '20270115', '25']]),
    align: ['start', 'start', 'start', 'start', 'right'],
  },
  {
    name: 'Signed amounts and currencies', note: 'Signs, accounting parentheses, currency symbols and recognized currency codes describe scalar amounts.',
    markdown: table(['Example', 'Amount'], [['Negative', '-12'], ['Accounting', '(12)'], ['Percent', '+5%'], ['True minus', '−3'], ['Compact', '$1.2k'], ['Suffix', '12 €'], ['Yen', '¥1,000'], ['Currency code', 'CHF 50'], ['Code suffix', '50 CHF']]),
    align: ['start', 'right'],
  },
  {
    name: 'Formatting and footnotes', note: 'Bold, italic and linked labels are read as their visible text. A trailing footnote mark does not turn an amount into a word; its text is kept.',
    markdown: table(['Style', 'Amount'], [['Bold', '**12**'], ['Italic', '*25*'], ['Link', '[42](https://example.com/amount)'], ['Superscript', '12¹'], ['Dagger', '25†'], ['Reference', '42[^source]'], ['Asterisk', '12*']]),
    align: ['start', 'right'],
  },
  {
    name: 'Inline code', note: 'Notes currently show inline code fences literally. These stay left. Enabling code formatting throughout notes is a separate product decision.',
    markdown: table(['Format', 'Value'], [['Code number', '`12`'], ['Code version', '`1.2.3`'], ['Code ID', '`#123`']]), align: ['start', 'start'],
  },
  { name: 'Single column', note: 'One column with several body rows.', markdown: table(['Count'], [['1'], ['12'], ['250']]), align: ['right'] },
  { name: 'Header only', note: 'No body values means no inferred alignment.', markdown: table(['Region', 'Count'], []), align: ['start', 'start'] },
  { name: '1 × 1', note: 'One header and one body cell.', markdown: table(['Count'], [['1']]), align: ['right'] },
  {
    name: '12 columns', note: 'A wide table should scroll inside its rounded card. Amounts must remain readable in full.',
    markdown: table(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], [Array.from({ length: 12 }, (_, i) => String(i + 1)), Array.from({ length: 12 }, (_, i) => String((i + 1) * 125))]), align: Array(12).fill('right'),
  },
  {
    name: 'Long cells', note: 'A 400-character note and an unbroken 80-character import reference. Keep all text available through wrapping or horizontal scrolling.',
    markdown: table(['Detail', 'Value'], [[longTableCell, '12'], [longTableId, '25'], ['https://example.com/exports/customer-notes?format=markdown&include=summary-and-transcript', '42']]), align: ['start', 'right'],
  },
  {
    name: 'Arabic', note: 'The real editor uses dir="auto". Text follows its language; numeric amounts align right.',
    markdown: table(['المنطقة', 'العدد'], [['الرياض', '12'], ['دبي', '25']]), align: ['start', 'right'],
  },
  {
    name: 'Hebrew', note: 'The real editor uses dir="auto". Text follows its language; numeric amounts align right.',
    markdown: table(['אזור', 'כמות'], [['תל אביב', '12'], ['חיפה', '25']]), align: ['start', 'right'],
  },
  {
    name: 'CJK and emoji', note: 'Names and emoji keep their full text. Numeric values are independent of the language around them.',
    markdown: table(['担当者', '件数', 'メモ'], [['王秀英', '12', '完了 ✅'], ['山田太郎', '25', '👩🏽‍💻 レビュー待ち'], ['김민수', '42', '검토 완료']]), align: ['start', 'right', 'start'],
  },
  {
    name: 'Explicit and inferred alignment', note: 'Paste this Markdown to compare explicit left, right and center columns with an inferred numeric column.',
    markdown: table(['Left', 'Right', 'Center', 'Inferred'], [['12', 'label', '25', '42'], ['24', 'word', '50', '84']], [':---', '---:', ':---:', '---']), align: ['left', 'right', 'center', 'right'], editable: true,
  },
  {
    name: 'Editing and undo', note: 'Edit an Amount cell: append a word to flip the column left, delete it to flip back, then undo. Changes stay in this review page only.',
    markdown: table(['Region', 'Amount'], [['North', '12'], ['South', '25']]), align: ['start', 'right'], editable: true,
  },
  {
    name: '1,000 rows', note: 'A large imported table below the 2,000,000-character note limit. This is an opt-in stress case; there is no table row limit or virtualization.',
    markdown: table(['Region', 'Amount'], Array.from({ length: 1000 }, (_, i) => [`Region ${i + 1}`, String((i + 1) * 125)])), align: ['start', 'right'],
  },
]
