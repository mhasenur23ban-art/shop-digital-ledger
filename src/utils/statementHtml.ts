import { Customer, LedgerEntry } from '../types';
import { formatAmount, formatDateTime } from './format';

function escapeHtml(value: string | number | undefined | null): string {
  const s = value === undefined || value === null ? '' : String(value);
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildPrintableStatementHtml(params: {
  customer: Customer;
  entries: LedgerEntry[];
  totalExp: number;
  totalDep: number;
  finalBalance: number;
}): string {
  const { customer, entries, totalExp, totalDep, finalBalance } = params;
  const printTime = formatDateTime(new Date());

  const rowsHtml =
    entries.length === 0
      ? `<tr><td colspan="8" style="text-align:center;padding:18px;color:#64748b;">কোনো লেনদেন সংরক্ষিত নেই।</td></tr>`
      : entries
          .map((row, idx) => {
            const sigCell =
              row.signatureBase64 && row.signatureBase64.startsWith('data:image')
                ? `<img src="${row.signatureBase64}" alt="স্বাক্ষর" style="height:28px;max-width:82px;object-fit:contain;display:block;margin:0 auto;" />`
                : '—';

            return `
              <tr>
                <td style="text-align:center;">${idx + 1}</td>
                <td>
                  <div style="font-weight:600;color:#0f172a;white-space:pre-line;line-height:1.45;">${escapeHtml(row.productDetails || '—')}</div>
                  <div style="font-size:10px;color:#475569;margin-top:2px;">${escapeHtml(row.dateTime)}</div>
                </td>
                <td style="text-align:right;font-variant-numeric:tabular-nums;">${formatAmount(row.previousBalance)}</td>
                <td style="text-align:right;font-variant-numeric:tabular-nums;color:#b91c1c;">${formatAmount(row.expenseAmount)}</td>
                <td style="text-align:right;font-variant-numeric:tabular-nums;color:#047857;">${formatAmount(row.depositAmount)}</td>
                <td style="text-align:right;font-variant-numeric:tabular-nums;font-weight:700;">${formatAmount(row.totalBalance)}</td>
                <td>${escapeHtml(row.comment || '—')}</td>
                <td style="text-align:center;">${sigCell}</td>
              </tr>
            `;
          })
          .join('');

  return `<!doctype html>
<html lang="bn">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(customer.name)} — হিসাব বিবরণী</title>
  <style>
    @page { margin: 10mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      font-family: "Noto Sans Bengali", system-ui, -apple-system, sans-serif;
      color: #0f172a;
      background: #ffffff;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      border-bottom: 2px solid #0f172a;
      padding-bottom: 10px;
      margin-bottom: 12px;
    }
    .title { margin: 0; font-size: 20px; font-weight: 700; }
    .meta { margin: 4px 0 0; font-size: 12px; color: #334155; }
    .due-box { text-align: right; font-size: 12px; }
    .due-amount { font-size: 18px; font-weight: 700; color: ${finalBalance > 0 ? '#b91c1c' : '#047857'}; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
    th, td { border: 1px solid #64748b; padding: 6px 7px; vertical-align: top; }
    thead th { background: #f1f5f9; font-weight: 700; }
    tr { page-break-inside: avoid; break-inside: avoid; }
    .summary {
      margin-top: 12px;
      padding-top: 8px;
      border-top: 1px solid #94a3b8;
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 18px;
      font-size: 13px;
      font-weight: 700;
    }
    .print-btn-bar {
      margin-bottom: 12px;
      text-align: right;
    }
    .print-btn-bar button {
      background: #0f172a;
      color: #fff;
      border: none;
      padding: 8px 16px;
      border-radius: 8px;
      font-size: 13px;
      cursor: pointer;
    }
    @media print {
      body { padding: 0; }
      .print-btn-bar { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="print-btn-bar">
    <button onclick="window.print()">প্রিন্ট / PDF সেভ করুন</button>
  </div>
  <div class="header">
    <div>
      <h1 class="title">দোকানের ডিজিটাল হিসাব খাতা</h1>
      <p class="meta">গ্রাহক: <strong>${escapeHtml(customer.name)}</strong>${customer.phone ? ` | ফোন: ${escapeHtml(customer.phone)}` : ''}</p>
      ${customer.addressNote ? `<p class="meta">ঠিকানা: ${escapeHtml(customer.addressNote)}</p>` : ''}
    </div>
    <div class="due-box">
      <div>প্রিন্ট: ${escapeHtml(printTime)}</div>
      <div class="due-amount">মোট বাকি: ${formatAmount(finalBalance)} ৳</div>
    </div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:5%;">#</th>
        <th style="width:27%;text-align:left;">তারিখ ও বিবরণ</th>
        <th style="width:11%;text-align:right;">পূর্বের বাকি</th>
        <th style="width:11%;text-align:right;">খরচ</th>
        <th style="width:11%;text-align:right;">জমা</th>
        <th style="width:11%;text-align:right;">মোট হিসাব</th>
        <th style="width:12%;text-align:left;">মন্তব্য</th>
        <th style="width:12%;text-align:center;">সিগনেচার</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
  <div class="summary">
    <span>সর্বমোট খরচ: ${formatAmount(totalExp)} ৳</span>
    <span>সর্বমোট জমা: ${formatAmount(totalDep)} ৳</span>
    <span>বর্তমান বাকি: ${formatAmount(finalBalance)} ৳</span>
  </div>
</body>
</html>`;
}

/**
 * Triggers printing cleanly inside an isolated hidden iframe so Tailwind layout
 * rules and scroll containers never produce blank or clipped printouts.
 * Returns true if print dialog invocation succeeded, false otherwise.
 */
export function printHtmlViaIframe(html: string): boolean {
  try {
    const existing = document.getElementById('khata-print-frame');
    if (existing) existing.remove();

    const iframe = document.createElement('iframe');
    iframe.id = 'khata-print-frame';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.setAttribute('aria-hidden', 'true');
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (!doc || !iframe.contentWindow) {
      iframe.remove();
      return false;
    }

    doc.open();
    doc.write(html);
    doc.close();

    // Give images (base64 signatures) a brief moment to paint before printing
    window.setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        // Fallback silently if sandboxed iframe blocks print
      }
      window.setTimeout(() => {
        iframe.remove();
      }, 2500);
    }, 250);

    return true;
  } catch {
    return false;
  }
}
