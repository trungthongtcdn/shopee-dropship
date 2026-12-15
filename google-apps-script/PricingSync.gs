// Bound to a DIFFERENT workbook than Sync.gs — "MII dữ liệu đối soát Luân up"
// (Luân's own SKU→price reference file, not Shopee's). Syncs only the
// "THÔNG TIN HÀNG HOÁ" tab, which uses a normal row-1 header (no "MII điền"
// banner row like the Shopee workbook), to the same backend under the
// "sku_pricing" tab, which only patches existing Product rows — see
// lib/sync/apply.ts's applySkuPricingPayload for why.

var PRICING_SHEET_NAME = "THÔNG TIN HÀNG HOÁ";
var PRICING_TAB = "sku_pricing";
var PRICING_REQUIRED_HEADERS = ["MÃ PHÂN LOẠI (SKU)", "MÃ KIOT", "GIÁ CẦN THU VỀ"];

function pricingComputeRowHash(values) {
  var raw = values.join("|");
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw);
  return digest
    .map(function (byte) {
      var v = (byte + 256) % 256;
      return v.toString(16).padStart(2, "0");
    })
    .join("");
}

function pricingRecordSyncError(message) {
  var props = PropertiesService.getScriptProperties();
  props.setProperty("last_error", String(message).slice(0, 500));
  props.setProperty("last_error_at", new Date().toISOString());
}

// The tab has been renamed before ("THÔNG TIN HÀNG HOÁ" became "1.THÔNG TIN HÀNG HOÁ"), so a
// number in front of the name is ignored.
function pricingTabKey(name) {
  return String(name).replace(/^\s*\d+\s*[.)-]\s*/, "").trim().normalize("NFC").toLowerCase();
}

function pricingFindSheet() {
  var spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  var exact = spreadsheet.getSheetByName(PRICING_SHEET_NAME);
  if (exact) return exact;
  var wanted = pricingTabKey(PRICING_SHEET_NAME);
  return spreadsheet.getSheets().filter(function (sheet) {
    return pricingTabKey(sheet.getName()) === wanted;
  })[0];
}

// Throwing marks the run failed, and Google mails the trigger's owner about it. Sending an
// empty list instead went unnoticed for weeks.
function pricingFail(message) {
  pricingRecordSyncError("sku_pricing: " + message);
  throw new Error("sku_pricing: " + message);
}

function readPricingRows() {
  var sheet = pricingFindSheet();
  if (!sheet) pricingFail("sheet not found: " + PRICING_SHEET_NAME);

  var lastRow = sheet.getLastRow();
  var lastColumn = sheet.getLastColumn();
  if (lastRow < 2) pricingFail("no rows in: " + sheet.getName());

  var headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
  var names = headers.map(function (header) {
    return String(header).trim().toLowerCase();
  });
  PRICING_REQUIRED_HEADERS.forEach(function (required) {
    if (names.indexOf(required.toLowerCase()) === -1) pricingFail("missing column " + required + " in: " + sheet.getName());
  });
  var range = sheet.getRange(2, 1, lastRow - 1, lastColumn);
  var values = range.getValues();
  // The date a price applies from is sent as the screen shows it: the workbooks use a US locale,
  // which stores a typed 03/11 as 11 March, and the server reads day/month.
  var shown = range.getDisplayValues();
  var dateColumn = names.map(function (name) {
    return name.normalize("NFC");
  }).indexOf("thời gian áp dụng".normalize("NFC"));

  return values.map(function (rowValues, i) {
    var data = {};
    headers.forEach(function (header, colIndex) {
      data[header] = colIndex === dateColumn ? shown[i][colIndex] : rowValues[colIndex];
    });
    return { rowIndex: i + 2, hash: pricingComputeRowHash(rowValues), data: data };
  });
}

function pushPricingPayload(rows) {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty("SYNC_WEBHOOK_URL");
  var secret = props.getProperty("SYNC_SECRET");

  var options = {
    method: "post",
    contentType: "application/json",
    headers: { "X-Sync-Secret": secret },
    payload: JSON.stringify({ tab: PRICING_TAB, rows: rows }),
    muteHttpExceptions: true,
  };

  for (var attempt = 1; attempt <= 3; attempt++) {
    var response = UrlFetchApp.fetch(url, options);
    var code = response.getResponseCode();

    if (code < 200 || code >= 300) {
      var detail = "sku_pricing -> HTTP " + code + " (attempt " + attempt + "/3): " + response.getContentText().slice(0, 300);
      Logger.log("ERROR: " + detail);
      pricingRecordSyncError(detail);
    }

    if (code < 500) return response;
    Utilities.sleep(2000 * attempt);
  }

  var exhausted = "sku_pricing -> push failed after 3 attempts (5xx)";
  Logger.log("ERROR: " + exhausted);
  pricingRecordSyncError(exhausted);
  return null;
}

function syncPricing() {
  var rows = readPricingRows();
  pushPricingPayload(rows);
}

function manualTestPricingSync() {
  var rows = readPricingRows();
  Logger.log(JSON.stringify(rows.slice(0, 3), null, 2));
}

function createPricingTimeTrigger() {
  ScriptApp.newTrigger("syncPricing").timeBased().everyMinutes(30).create();
}
