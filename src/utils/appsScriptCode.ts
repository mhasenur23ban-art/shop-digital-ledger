export const APPS_SCRIPT_CODE = `/**
 * দোকানের ডিজিটাল হিসাব খাতা — Google Apps Script Backend (Code.gs)
 * Unlimited Lakhs-Scale Edition: TextFinder Lookup + Batch Write + Auto-Sharding + Full Cloud Restore
 *
 * Features:
 * 1. LockService.getScriptLock() prevents overlapping concurrent writes & race conditions
 * 2. Fast TextFinder ID lookup (NEVER pulls 100k+ full rows into memory -> zero timeout)
 * 3. Batch setValues() appends new rows in a single atomic call
 * 4. Automatic overflow sharding (All_Transactions -> All_Transactions_2 -> ...) at 450,000 rows
 * 5. Paginated pull_backup action allows restoring all Customers, Products & Transactions to a new phone
 * 6. Saves handwritten base64 PNG signatures into Drive folder "Customer_Signatures"
 * 7. Always returns verified {"status": "success"} JSON ONLY after sheets are flushed
 */

var SHEET_CUSTOMERS = 'Customers_Master';
var SHEET_TRANSACTIONS = 'All_Transactions';
var SHEET_PRODUCTS = 'Products_Master';
var SIGNATURE_FOLDER_NAME = 'Customer_Signatures';
var RECOVERY_FOLDER_NAME = 'Hisab_Khata_Recovery_Backup';
var MAX_ROWS_PER_TXN_SHEET = 450000;

var TXN_HEADERS = [
  'Transaction_ID',
  'Customer_ID',
  'Customer_Name',
  'Col1_Date_Details',
  'Col2_Previous_Balance',
  'Col3_Expense_Amount',
  'Col3_Expense_Time',
  'Col4_Deposit_Amount',
  'Col4_Deposit_Time',
  'Col5_Total_Balance',
  'Col5_Total_Time',
  'Col6_Comment',
  'Col7_Signature_Drive_Link',
  'Updated_At',
  'Status'
];

function doPost(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) {
    return jsonResponse_({
      status: 'error',
      message: 'Server busy processing another sync. Retrying shortly.'
    });
  }
  try {
    var payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var action = payload.action || 'sync_batch';
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureSheets_(ss);

    if (action === 'sync_batch') {
      var res = handleBatchSync_(ss, payload);
      SpreadsheetApp.flush();
      return jsonResponse_(res);
    }
    if (action === 'pull_backup') {
      var pullRes = handlePullBackup_(ss, payload);
      return jsonResponse_(pullRes);
    }
    if (action === 'setup_recovery') {
      var recRes = handleSetupRecovery_(ss, payload);
      SpreadsheetApp.flush();
      return jsonResponse_(recRes);
    }
    if (action === 'ping') {
      var folder = getOrCreateFolder_(SIGNATURE_FOLDER_NAME);
      SpreadsheetApp.flush();
      return jsonResponse_({
        status: 'success',
        message: 'Connected successfully',
        sheetsReady: true,
        folderCreated: !!folder,
        folderName: SIGNATURE_FOLDER_NAME,
        sheetUrl: ss.getUrl()
      });
    }
    return jsonResponse_({ status: 'error', message: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse_({ status: 'error', message: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureSheets_(ss);
    var custSheet = ss.getSheetByName(SHEET_CUSTOMERS);
    var prodSheet = ss.getSheetByName(SHEET_PRODUCTS);
    return jsonResponse_({
      status: 'success',
      customersCount: Math.max(0, custSheet.getLastRow() - 1),
      productsCount: Math.max(0, prodSheet.getLastRow() - 1),
      sheetUrl: ss.getUrl()
    });
  } catch (err) {
    return jsonResponse_({ status: 'error', message: String(err) });
  }
}

function ensureSheets_(ss) {
  var custSheet = ss.getSheetByName(SHEET_CUSTOMERS);
  if (!custSheet) {
    custSheet = ss.insertSheet(SHEET_CUSTOMERS);
    custSheet.appendRow([
      'Customer_ID',
      'Name',
      'Phone',
      'Address_Note',
      'Current_Balance',
      'Last_Updated'
    ]);
    custSheet.setFrozenRows(1);
  }

  var txnSheet = ss.getSheetByName(SHEET_TRANSACTIONS);
  if (!txnSheet) {
    txnSheet = ss.insertSheet(SHEET_TRANSACTIONS);
    txnSheet.appendRow(TXN_HEADERS);
    txnSheet.setFrozenRows(1);
  }

  var prodSheet = ss.getSheetByName(SHEET_PRODUCTS);
  if (!prodSheet) {
    prodSheet = ss.insertSheet(SHEET_PRODUCTS);
    prodSheet.appendRow(['Product_ID', 'Product_Name', 'Default_Price', 'Last_Updated']);
    prodSheet.setFrozenRows(1);
  }
}

function getAllTransactionSheets_(ss) {
  var sheets = ss.getSheets();
  var out = [];
  for (var i = 0; i < sheets.length; i++) {
    var name = sheets[i].getName();
    if (name === SHEET_TRANSACTIONS || name.indexOf(SHEET_TRANSACTIONS + '_') === 0) {
      out.push(sheets[i]);
    }
  }
  return out;
}

function getWritableTransactionSheet_(ss) {
  var shards = getAllTransactionSheets_(ss);
  var lastSheet = shards[shards.length - 1];
  if (lastSheet && lastSheet.getLastRow() < MAX_ROWS_PER_TXN_SHEET) {
    return lastSheet;
  }
  var nextIndex = shards.length + 1;
  var newName = SHEET_TRANSACTIONS + '_' + nextIndex;
  var sheet = ss.insertSheet(newName);
  sheet.appendRow(TXN_HEADERS);
  sheet.setFrozenRows(1);
  return sheet;
}

function findRowById_(sheet, idStr) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  var found = sheet.getRange(2, 1, lastRow - 1, 1)
    .createTextFinder(idStr)
    .matchEntireCell(true)
    .findNext();
  return found ? found.getRow() : 0;
}

function appendBatchRows_(sheet, rows, colCount) {
  if (!rows || rows.length === 0) return;
  var startRow = sheet.getLastRow() + 1;
  sheet.getRange(startRow, 1, rows.length, colCount).setValues(rows);
}

function getOrCreateFolder_(folderName) {
  var folders = DriveApp.getFoldersByName(folderName);
  if (folders.hasNext()) {
    return folders.next();
  }
  return DriveApp.createFolder(folderName);
}

function saveSignatureToDrive_(folder, base64Data, txnId, customerName) {
  if (!base64Data || String(base64Data).indexOf('data:image') !== 0) {
    return '';
  }
  var safeName = String(customerName || 'customer').replace(/[\\\\/:*?"<>|]/g, '_');
  var fileName = 'sig_' + txnId + '_' + safeName + '.png';

  var existingFiles = folder.getFilesByName(fileName);
  if (existingFiles.hasNext()) {
    return existingFiles.next().getUrl();
  }

  var parts = base64Data.split(',');
  if (parts.length < 2) return '';
  var mimeMatch = parts[0].match(/:(.*?);/);
  var contentType = mimeMatch ? mimeMatch[1] : 'image/png';
  var bytes = Utilities.base64Decode(parts[1]);
  var blob = Utilities.newBlob(bytes, contentType, fileName);
  var file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file.getUrl();
}

function parseIsoMs_(val) {
  if (!val) return 0;
  var ms = Date.parse(String(val));
  return isNaN(ms) ? 0 : ms;
}

function parseSheetDateTimeMs_(dateTimeStr, fallbackIso) {
  var m = /^(\\d{2})\\/(\\d{2})\\/(\\d{4})\\s+(\\d{2}):(\\d{2}):(\\d{2})/.exec(String(dateTimeStr || ''));
  if (m) {
    return new Date(
      Number(m[3]),
      Number(m[2]) - 1,
      Number(m[1]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6])
    ).getTime();
  }
  var iso = parseIsoMs_(fallbackIso);
  return iso || Date.now();
}

function handlePullBackup_(ss, payload) {
  var phase = String(payload.phase || 'meta');
  var offset = Math.max(0, Number(payload.offset) || 0);
  var limit = Math.min(2000, Math.max(50, Number(payload.limit) || 500));

  if (phase === 'meta') {
    var custSheet = ss.getSheetByName(SHEET_CUSTOMERS);
    var prodSheet = ss.getSheetByName(SHEET_PRODUCTS);
    var shards = getAllTransactionSheets_(ss);
    var totalTxns = 0;
    for (var i = 0; i < shards.length; i++) {
      totalTxns += Math.max(0, shards[i].getLastRow() - 1);
    }
    return {
      status: 'success',
      customers: readCustomersSlice_(custSheet, 0, 50000),
      products: readProductsSlice_(prodSheet, 0, 50000),
      totalTransactions: totalTxns,
      shardCount: shards.length,
      sheetUrl: ss.getUrl()
    };
  }

  if (phase === 'transactions') {
    var shardIdx = Math.max(0, Number(payload.shardIndex) || 0);
    var shardsList = getAllTransactionSheets_(ss);
    if (shardIdx >= shardsList.length) {
      return {
        status: 'success',
        transactions: [],
        nextOffset: 0,
        nextShardIndex: shardIdx,
        done: true
      };
    }
    var sheet = shardsList[shardIdx];
    var totalRows = Math.max(0, sheet.getLastRow() - 1);
    if (offset >= totalRows) {
      var nextShard = shardIdx + 1;
      return {
        status: 'success',
        transactions: [],
        nextOffset: 0,
        nextShardIndex: nextShard,
        done: nextShard >= shardsList.length
      };
    }
    var count = Math.min(limit, totalRows - offset);
    var data = sheet.getRange(offset + 2, 1, count, 15).getValues();
    var txns = [];
    for (var r = 0; r < data.length; r++) {
      var row = data[r];
      var tid = String(row[0] || '');
      if (!tid) continue;
      var col1 = String(row[3] || '');
      var pipeIdx = col1.indexOf(' | ');
      var dateTime = pipeIdx >= 0 ? col1.slice(0, pipeIdx) : col1;
      var productDetails = pipeIdx >= 0 ? col1.slice(pipeIdx + 3) : '';
      var updatedAtStr = row[13] ? String(row[13]) : new Date().toISOString();
      var statusStr = String(row[14] || 'ACTIVE');

      txns.push({
        id: tid,
        customerId: String(row[1] || ''),
        customerName: String(row[2] || ''),
        dateTime: dateTime,
        createdAtMs: parseSheetDateTimeMs_(dateTime, updatedAtStr),
        productDetails: productDetails,
        previousBalance: Number(row[4]) || 0,
        expenseAmount: Number(row[5]) || 0,
        expenseTime: String(row[6] || ''),
        depositAmount: Number(row[7]) || 0,
        depositTime: String(row[8] || ''),
        totalBalance: Number(row[9]) || 0,
        totalTime: String(row[10] || ''),
        comment: String(row[11] || ''),
        signatureBase64: '',
        signatureDriveLink: String(row[12] || '') || undefined,
        updatedAt: updatedAtStr,
        synced: true,
        deleted: statusStr === 'DELETED' ? true : undefined
      });
    }
    var nextOff = offset + count;
    var finishedShard = nextOff >= totalRows;
    var nextShardIdx = finishedShard ? shardIdx + 1 : shardIdx;
    return {
      status: 'success',
      transactions: txns,
      nextOffset: finishedShard ? 0 : nextOff,
      nextShardIndex: nextShardIdx,
      done: nextShardIdx >= shardsList.length
    };
  }

  return { status: 'error', message: 'Unknown pull_backup phase' };
}

function readCustomersSlice_(sheet, offset, limit) {
  if (!sheet || sheet.getLastRow() < 2) return [];
  var count = Math.min(limit, sheet.getLastRow() - 1 - offset);
  if (count <= 0) return [];
  var data = sheet.getRange(offset + 2, 1, count, 6).getValues();
  var list = [];
  for (var i = 0; i < data.length; i++) {
    var r = data[i];
    if (!r[0]) continue;
    var upd = r[5] ? String(r[5]) : new Date().toISOString();
    list.push({
      id: String(r[0]),
      name: String(r[1] || ''),
      phone: String(r[2] || ''),
      addressNote: String(r[3] || ''),
      currentBalance: Number(r[4]) || 0,
      createdAt: upd,
      updatedAt: upd,
      synced: true
    });
  }
  return list;
}

function readProductsSlice_(sheet, offset, limit) {
  if (!sheet || sheet.getLastRow() < 2) return [];
  var count = Math.min(limit, sheet.getLastRow() - 1 - offset);
  if (count <= 0) return [];
  var data = sheet.getRange(offset + 2, 1, count, 4).getValues();
  var list = [];
  for (var i = 0; i < data.length; i++) {
    var r = data[i];
    if (!r[0]) continue;
    list.push({
      id: String(r[0]),
      name: String(r[1] || ''),
      defaultPrice: Number(r[2]) || 0,
      updatedAt: r[3] ? String(r[3]) : new Date().toISOString(),
      synced: true
    });
  }
  return list;
}

function handleBatchSync_(ss, payload) {
  var customers = payload.customers || [];
  var transactions = payload.transactions || [];
  var products = payload.products || [];

  var custSheet = ss.getSheetByName(SHEET_CUSTOMERS);
  var prodSheet = ss.getSheetByName(SHEET_PRODUCTS);
  var sigFolder = null;
  var nowIso = new Date().toISOString();
  var skippedDuplicates = 0;

  // 1. Upsert Customers (TextFinder + Batch Append)
  var syncedCustIds = [];
  var newCustRows = [];
  var seenNewCust = {};

  customers.forEach(function(c) {
    if (!c || !c.id) return;
    var idStr = String(c.id);
    var incomingMs = parseIsoMs_(c.updatedAt || nowIso);
    var rowVals = [
      idStr,
      c.name || '',
      c.phone || '',
      c.addressNote || '',
      Number(c.currentBalance) || 0,
      c.updatedAt || nowIso
    ];

    var existingRow = findRowById_(custSheet, idStr);
    if (existingRow > 0) {
      var existingUpdated = custSheet.getRange(existingRow, 6).getValue();
      if (incomingMs >= parseIsoMs_(existingUpdated)) {
        custSheet.getRange(existingRow, 1, 1, 6).setValues([rowVals]);
      } else {
        skippedDuplicates++;
      }
    } else if (!seenNewCust[idStr]) {
      seenNewCust[idStr] = true;
      newCustRows.push(rowVals);
    }
    syncedCustIds.push(idStr);
  });
  appendBatchRows_(custSheet, newCustRows, 6);

  // 2. Upsert Transactions across Shards (TextFinder + Batch Append + Auto-Sharding)
  var txnShards = getAllTransactionSheets_(ss);
  var signatureLinks = {};
  var syncedTxnIds = [];
  var newTxnRows = [];
  var seenNewTxn = {};

  transactions.forEach(function(t) {
    if (!t || !t.id) return;
    var idStr = String(t.id);
    var incomingMs = parseIsoMs_(t.updatedAt || nowIso);
    var incomingStatus = t.deleted ? 'DELETED' : 'ACTIVE';

    var targetSheet = null;
    var existingRow = 0;
    for (var s = 0; s < txnShards.length; s++) {
      var rNum = findRowById_(txnShards[s], idStr);
      if (rNum > 0) {
        targetSheet = txnShards[s];
        existingRow = rNum;
        break;
      }
    }

    var existingMeta = null;
    if (existingRow > 0 && targetSheet) {
      var existingSlice = targetSheet.getRange(existingRow, 13, 1, 3).getValues()[0];
      existingMeta = {
        sigLink: String(existingSlice[0] || ''),
        updatedAt: existingSlice[1],
        status: String(existingSlice[2] || 'ACTIVE')
      };
      if (incomingMs <= parseIsoMs_(existingMeta.updatedAt) && incomingStatus === existingMeta.status) {
        if (existingMeta.sigLink) signatureLinks[idStr] = existingMeta.sigLink;
        skippedDuplicates++;
        syncedTxnIds.push(idStr);
        return;
      }
    }

    var sigLink = t.signatureDriveLink || (existingMeta ? existingMeta.sigLink : '') || '';
    if (!t.deleted && t.signatureBase64 && String(t.signatureBase64).indexOf('data:image') === 0 && !sigLink) {
      if (!sigFolder) {
        sigFolder = getOrCreateFolder_(SIGNATURE_FOLDER_NAME);
      }
      try {
        sigLink = saveSignatureToDrive_(sigFolder, t.signatureBase64, idStr, t.customerName);
      } catch (err) {
        sigLink = existingMeta ? existingMeta.sigLink : '';
      }
    }

    if (sigLink) {
      signatureLinks[idStr] = sigLink;
    }

    var col1Text = (t.dateTime || '') + (t.productDetails ? ' | ' + t.productDetails : '');
    var rowVals = [
      idStr,
      t.customerId || '',
      t.customerName || '',
      col1Text,
      Number(t.previousBalance) || 0,
      Number(t.expenseAmount) || 0,
      t.expenseTime || '',
      Number(t.depositAmount) || 0,
      t.depositTime || '',
      Number(t.totalBalance) || 0,
      t.totalTime || '',
      t.comment || '',
      sigLink,
      t.updatedAt || nowIso,
      incomingStatus
    ];

    if (existingRow > 0 && targetSheet) {
      targetSheet.getRange(existingRow, 1, 1, 15).setValues([rowVals]);
    } else if (!seenNewTxn[idStr]) {
      seenNewTxn[idStr] = true;
      newTxnRows.push(rowVals);
    }
    syncedTxnIds.push(idStr);
  });

  if (newTxnRows.length > 0) {
    var writableSheet = getWritableTransactionSheet_(ss);
    appendBatchRows_(writableSheet, newTxnRows, 15);
  }

  // 3. Upsert Products (TextFinder + Batch Append)
  var syncedProdIds = [];
  var newProdRows = [];
  var seenNewProd = {};

  products.forEach(function(p) {
    if (!p || !p.id) return;
    var idStr = String(p.id);
    var rowVals = [
      idStr,
      p.name || '',
      Number(p.defaultPrice) || 0,
      p.updatedAt || nowIso
    ];
    var existingRow = findRowById_(prodSheet, idStr);
    if (existingRow > 0) {
      prodSheet.getRange(existingRow, 1, 1, 4).setValues([rowVals]);
    } else if (!seenNewProd[idStr]) {
      seenNewProd[idStr] = true;
      newProdRows.push(rowVals);
    }
    syncedProdIds.push(idStr);
  });
  appendBatchRows_(prodSheet, newProdRows, 4);

  return {
    status: 'success',
    syncedCustomers: syncedCustIds.length,
    syncedTransactions: syncedTxnIds.length,
    syncedProducts: syncedProdIds.length,
    syncedCustomerIds: syncedCustIds,
    syncedTransactionIds: syncedTxnIds,
    syncedProductIds: syncedProdIds,
    skippedDuplicates: skippedDuplicates,
    signatureLinks: signatureLinks,
    sheetUrl: ss.getUrl(),
    syncedAt: nowIso
  };
}

function escapeHtmlGas_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shareEditorSafe_(target, email) {
  try {
    target.addEditor(email);
    return true;
  } catch (err) {
    return false;
  }
}

function handleSetupRecovery_(ss, payload) {
  var email = String(payload.recoveryEmail || '').trim().toLowerCase();
  var recoveryLink = String(payload.recoveryLink || '').trim();
  if (!email || email.indexOf('@') < 1 || email.indexOf('.') < 0) {
    return { status: 'error', message: 'সঠিক বিকল্প Gmail ঠিকানা দিন।' };
  }

  var sigFolder = getOrCreateFolder_(SIGNATURE_FOLDER_NAME);
  var recFolder = getOrCreateFolder_(RECOVERY_FOLDER_NAME);

  var sheetShared = shareEditorSafe_(ss, email);
  var sigShared = shareEditorSafe_(sigFolder, email);
  var recFolderShared = shareEditorSafe_(recFolder, email);

  var sheetUrl = ss.getUrl();
  var sigFolderUrl = sigFolder.getUrl();
  var nowStr = new Date().toLocaleString('en-GB', { hour12: false });

  var htmlBody =
    '<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8" />' +
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />' +
    '<title>হিসাব খাতা — বিকল্প রিকভারি লিংক</title>' +
    '<style>body{font-family:sans-serif;background:#f8fafc;color:#0f172a;padding:20px;margin:0}' +
    '.card{max-width:560px;margin:24px auto;background:#fff;border:1px solid #cbd5e1;border-radius:16px;padding:24px}' +
    'h1{font-size:20px;margin:0 0 8px}p{font-size:14px;color:#475569;line-height:1.5}' +
    '.btn{display:block;text-align:center;text-decoration:none;padding:14px 18px;border-radius:12px;font-weight:700;font-size:15px;margin:12px 0}' +
    '.primary{background:#0f172a;color:#fff}.secondary{background:#f1f5f9;color:#0f172a;border:1px solid #cbd5e1}' +
    '.box{background:#f8fafc;border:1px solid #e2e8f0;padding:10px;border-radius:10px;word-break:break-all;font-size:12px;color:#334155}</style></head>' +
    '<body><div class="card">' +
    '<h1>দোকানের ডিজিটাল হিসাব খাতা — জরুরি রিকভারি লিংক</h1>' +
    '<p>বিকল্প ইমেইল: <strong>' + escapeHtmlGas_(email) + '</strong><br/>আপডেট সময়: ' + escapeHtmlGas_(nowStr) + '</p>' +
    '<p>ফোন হারালে বা মূল জিমেইলের পাসওয়ার্ড ভুলে গেলে নিচের বাটনে চাপ দিলেই সরাসরি অ্যাপ খুলে সব গ্রাহক ও লেনদেনের হিস্টোরি ফিরে আসবে:</p>' +
    (recoveryLink ? '<a class="btn primary" href="' + escapeHtmlGas_(recoveryLink) + '">অ্যাপস খুলে সব হিসাব রিস্টোর করুন</a>' : '') +
    '<a class="btn secondary" href="' + escapeHtmlGas_(sheetUrl) + '">Google Sheet স্প্রেডশিট দেখুন</a>' +
    '<a class="btn secondary" href="' + escapeHtmlGas_(sigFolderUrl) + '">কাস্টমার সিগনেচার ফোল্ডার খুলুন</a>' +
    (recoveryLink ? '<p style="font-size:12px;margin-top:16px">ডাইরেক্ট লিংক:</p><div class="box">' + escapeHtmlGas_(recoveryLink) + '</div>' : '') +
    '</div></body></html>';

  var fileName = 'Hisab_Khata_Direct_App_Link.html';
  var existing = recFolder.getFilesByName(fileName);
  var linkFile;
  if (existing.hasNext()) {
    linkFile = existing.next();
    linkFile.setContent(htmlBody);
  } else {
    linkFile = recFolder.createFile(fileName, htmlBody, MimeType.HTML);
  }
  shareEditorSafe_(linkFile, email);

  return {
    status: 'success',
    sharedWith: email,
    sheetShared: sheetShared,
    sigShared: sigShared,
    recFolderShared: recFolderShared,
    sheetUrl: sheetUrl,
    recoveryFileUrl: linkFile.getUrl(),
    recoveryFolderUrl: recFolder.getUrl(),
    updatedAt: nowStr
  };
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
`;

export const DEPLOYMENT_STEPS_BN = [
  '১. Google Drive থেকে নতুন একটি Google Sheets তৈরি করুন (যেমন: "দোকানের হিসাব খাতা")।',
  '২. উপরের মেনু থেকে Extensions → Apps Script খুলুন।',
  '৩. এডিটরের আগের কোড মুছে নিচের সম্পূর্ণ Code.gs কোডটি পেস্ট করে সেভ (Ctrl+S) করুন।',
  '৪. ডানপাশের Deploy → New deployment → Select type: Web app নির্বাচন করুন।',
  '৫. Execute as: "Me" এবং Who has access: "Anyone" দিয়ে Deploy করুন ও অনুমতি দিন।',
  '৬. প্রাপ্ত Web App URL (…/exec) কপি করে উপরের বক্সে পেস্ট করে "লিংক সেভ ও টেস্ট করুন" চাপুন।',
];

export const UPDATE_STEPS_BN = [
  '১. উপরের "কোড কপি করুন" বাটনে চাপুন।',
  '২. আপনার আগে তৈরি Google Sheet খুলে Extensions → Apps Script-এ যান।',
  '৩. আগের সব কোড সিলেক্ট করে মুছে দিন এবং নতুন কপি করা কোড পেস্ট করে Save (Ctrl+S) দিন।',
  '৪. উপরে ডানে Deploy → Manage deployments → পেন্সিল (Edit) আইকনে চাপুন।',
  '৫. Version ঘরে "New version" সিলেক্ট করে Deploy চাপুন — পুরোনো URL-ই ঠিক থাকবে, কিছু বদলাতে হবে না।',
];
