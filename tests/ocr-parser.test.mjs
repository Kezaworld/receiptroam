// Unit tests for the receipt parser. Run: node tests/ocr-parser.test.mjs
// (Node 24 type-strips the .ts import; no test framework needed.)
import assert from 'node:assert';
import { parseReceipt, cleanMerchantName } from '../src/lib/receiptParser.ts';

const NOW = new Date('2026-12-19T12:00:00');
let passed = 0;
function check(name, lines, expected) {
  const got = parseReceipt(lines, NOW);
  for (const [k, v] of Object.entries(expected)) {
    assert.strictEqual(got[k], v, `${name}: ${k} expected ${v}, got ${got[k]} (${JSON.stringify(got)})`);
  }
  passed++;
  console.log(`ok - ${name}`);
}

// Abra's Wendy's receipt, Build 4 (Dec 19, 2026): "Total Items 2" above
// Tax / PUW Total, money in a separate right-hand column. Old parser
// filled Amount=2, Tax blank. Total $10.20, subtotal $9.38, tax $0.82.
check('Wendy split-column (labels and amounts separate lines)', [
  "Wendy's Restaurant #00010874",
  '7520 Beach Blvd',
  '12/19/2026 1:53 PM',
  '2 Large Fries (@4.69)',
  '9.38',
  'Total Items 2',
  'Tax',
  '0.82',
  'PUW Total',
  '10.20',
  'Visa ************1234',
], { amount: 10.2, tax: 0.82, date: '2026-12-19', time: '13:53' });

// Same receipt, amounts grouped after all labels (column reading order).
check('Wendy amounts grouped at end', [
  "Wendy's Restaurant #00010874",
  '12/19/2026',
  '2 Large Fries',
  'Total Items 2',
  'Tax',
  'PUW Total',
  '9.38',
  '0.82',
  '10.20',
], { amount: 10.2, tax: 0.82 });

// Same-line labels (classic layout).
check('same-line Total and Tax', [
  'Corner Cafe',
  '12/18/2026',
  'Latte 5.50',
  'Subtotal 5.50',
  'Tax 0.48',
  'Total 5.98',
], { amount: 5.98, tax: 0.48, date: '2026-12-18' });

// Tax line with a percentage before the money.
check('tax percent then money', [
  'Shop',
  'Subtotal $20.00',
  'Sales Tax 8.75% $1.75',
  'Grand Total $21.75',
], { amount: 21.75, tax: 1.75 });

// No tax printed: tax stays null, amount is the total (not change/cash).
check('no tax, cash and change ignored', [
  'Market',
  'Bread 3.25',
  'Total 3.25',
  'Cash 5.00',
  'Change 1.75',
], { amount: 3.25, tax: null });

// Quantity lines never become the amount.
check('total items only plus largest decimal', [
  'Store',
  'Total Items 3',
  'Item A 12.00',
  'Item B 8.50',
], { amount: 12, tax: null });

// Date sanity: OCR year misread 2006 -> 2026 (Abra scan 2).
check('year 2006 repaired to 2026', [
  "Wendy's Restaurant #00010814",
  '12/19/2006 1:53 PM',
  'PUW Total 10.20',
], { date: '2026-12-19', amount: 10.2 });

// Two-digit year misread also repaired.
check('two-digit year 06 repaired', [
  'Cafe',
  '12/19/06',
  'Total 4.00',
], { date: '2026-12-19' });

// A genuinely old/far date with no near one-digit fix is dropped (''),
// so the app falls back to today instead of storing a wrong year.
check('far date dropped', [
  'Cafe',
  '01/05/1999',
  'Total 4.00',
], { date: '' });

// Amount Due wording, thousands separator.
check('amount due with comma', [
  'Hotel',
  'Room 1,200.00',
  'Tax 144.00',
  'Amount Due 1,344.00',
], { amount: 1344, tax: 144 });


// Build 6: real-Vision variants that defeated Build 5
check('tax as .82, total comma decimal', ["Wendy's",'Subtotal 9.38','Tax .82','PUW Total 10,20'], {amount:10.2,tax:0.82});
check('letter O in amounts', ["Wendy's",'Subtotal 9.38','Tax O.82','Total 1O.2O'], {amount:10.2,tax:0.82});
check('tax token missed, implied from subtotal+largest', ["Wendy's",'9.38','Total Items 2','Tax','PUW Total','10.20'], {amount:10.2,tax:0.82});
check('amount mis-picked as subtotal, tax missed', ['Cafe','Subtotal 9.38','Tax','Total 9.38','10.20'], {amount:10.2,tax:0.82});
check('split cash/change column not amount', ['Market','Subtotal 9.38','Tax 0.82','Total 10.20','Cash','20.00','Change','9.80'], {amount:10.2,tax:0.82});
check('spaces in amounts', ['Cafe','Subtotal 9 . 38','Tax 0 . 82','Total $ 10 . 20'], {amount:10.2,tax:0.82});
check('row-joined labels', ["Wendy's Restaurant",'Total Items 2','Tax  0.82','PUW Total  10.20'], {amount:10.2,tax:0.82});
check('implausible tax neighbour corrected', ['Cafe','Subtotal 9.38','Tax','9.38','Total 10.20'], {amount:10.2,tax:0.82});


// Clare's Amazon packing slip, Samsung v1 Dec 29, 2026: amount/tax/date
// were right, shop filled with barcode garbage, order number blank.
check('Amazon packing slip (rotated/code lines first)', [
  '0/NBBKQDzGc/-1 of 1-//DX7-CART-B/next',
  'Order ID 111-5449334-7115469',
  'Good to Great: Why Some Companies Make the Leap',
  'Subtotal 18.58',
  'Tax 1.63',
  'Total 20.21',
  '12/28/2026 5:00 PM',
  'Returns: amazon.com/returns',
], { merchant: 'Amazon', receiptNumber: '111-5449334-7115469', amount: 20.21, tax: 1.63, date: '2026-12-28' });

// Order label split from number by column reading order.
check('Amazon order number shape anywhere', [
  'Packing Slip',
  '111-5449334-7115469',
  'Order ID',
  'Total 20.21',
], { receiptNumber: '111-5449334-7115469', amount: 20.21 });

// Code-only top lines: merchant blank, never garbage.
check('barcode garbage never merchant', [
  'X7K9/QP2M-3 of 4-CART-A',
  '12/28/2026',
  'Total 9.99',
], { merchant: '', amount: 9.99 });

// Clean title-case shop still wins.
check('title-case merchant', [
  'Corner Cafe',
  'Total 5.98',
], { merchant: 'Corner Cafe', amount: 5.98 });


// Total-amount tiers (Clare, Dec 30, 2026): the Amazon slip's $20.21 was
// only the shipment total; the real order total was $36 and change.
// A labelled order/grand total must win over a shipment total.
check('Amazon shipment total vs order total -> order total', [
  'Order ID 111-5449334-7115469',
  'Good to Great: Why Some Companies Make the Leap',
  'Subtotal 18.58',
  'Tax 1.63',
  'Shipment total 20.21',
  'Order total 36.47',
  '12/28/2026 5:00 PM',
  'Returns: amazon.com/returns',
], { merchant: 'Amazon', amount: 36.47, date: '2026-12-28' });

// Same, order total printed first and split onto its own line
// (label and amount in separate columns).
check('Amazon grand total split-line beats shipment total', [
  'Grand total',
  '36.47',
  'Shipment total 20.21',
  'Total before tax 34.84',
  'amazon.com',
], { merchant: 'Amazon', amount: 36.47 });

// Total due also outranks a partial shipment total.
check('total due beats shipment total', [
  'Shipment total 20.21',
  'Total due 36.47',
], { amount: 36.47 });

// Wendy's classic layout still picks the real total over subtotal+tax.
check("Wendy's subtotal/tax/total same-line", [
  "Wendy's Restaurant #00010874",
  '12/19/2026 1:53 PM',
  'Subtotal 9.38',
  'Tax 0.82',
  'Total 10.20',
], { amount: 10.2, tax: 0.82, date: '2026-12-19' });


// Extreme-clean display (Dec 30, 2026): old saved garbage-paragraph
// company names clean up; uncleanable -> '' (UI shows "Receipt").
function checkClean(name, raw, expected) {
  assert.strictEqual(cleanMerchantName(raw), expected, `${name}: got ${cleanMerchantName(raw)}`);
  passed++; console.log(`ok - ${name}`);
}
checkClean('saved Amazon garbage paragraph -> Amazon',
  '0/NBBKQDzGc/-1 of 1-//DX7-CART-B/next-1 dc/0/1228-17:00/1228-11:46 Visit Amazon.com/returns Return or replace your item separately. quicker service. We have sent this part of your order to ensure Qty. Your order of December 28, 2026 (Order ID Purchase Order#: School',
  'Amazon');
checkClean('uncleanable code garbage -> blank', 'X7K9/QP2M-3 of 4-CART-A/next-9 zz/0/0101', '');
checkClean('clean company kept', 'Corner Cafe', 'Corner Cafe');
checkClean('long sentence no merchant -> blank',
  'Thank you for shopping with us today please come back again soon and tell all of your friends about our wonderful store specials', '');

// v7 (Clare device test Dec 30, 2026): re-scan still picked the $20.21
// shipment total over "Paid via Credit/Debit" $36.51, and filled today
// instead of "Your order of December 28, 2026".
check('Amazon Paid via Credit/Debit + order-of date (v7)', [
  '0/NBBKQDzGc/-1 of 1-//DX7-CART-B/next',
  'Your order of December 28, 2026 (Order ID 111-5449334-7115469)',
  'Good to Great: Why Some Companies Make the Leap',
  'Shipment total 20.21',
  'Paid via Credit/Debit $36.51',
  'Expected Delivery Date Mon 12/28/2026',
  'Returns: amazon.com/returns',
], { merchant: 'Amazon', amount: 36.51, date: '2026-12-28' });

// Paid-via amount split onto the neighbouring line (right column).
check('Paid via amount on next line beats shipment total', [
  'Shipment total 20.21',
  'Paid via Credit/Debit',
  '36.51',
  'amazon.com',
], { merchant: 'Amazon', amount: 36.51 });

// Payment total / charged-to wordings are tier 1 too.
check('payment total beats shipment total', [
  'Shipment total 20.21',
  'Payment total 36.51',
], { amount: 36.51 });
check('charged to beats shipment total', [
  'Shipment total 20.21',
  'Charged to Visa ****1234 36.51',
], { amount: 36.51 });

// Order date wins over an earlier expected-delivery date, and long-month
// OCR variants (no space after comma, ordinal) still parse — never today.
check('order date beats earlier delivery date', [
  'Expected delivery January 2, 2027',
  'Order date: December 28,2026',
  'Total 36.51',
], { amount: 36.51, date: '2026-12-28' });
check('your order of ordinal long date', [
  'Your order of December 28th, 2026',
  'Total 36.51',
], { date: '2026-12-28' });
check('date of purchase phrase', [
  'Date of purchase 12/28/2026',
  'Expected Delivery Date 01/02/2027',
  'Total 36.51',
], { date: '2026-12-28' });

// v8 (Clare device video Dec 30, 2026): slip scanned SIDEWAYS. Date was
// right, company blank (amazon.com logo vertical), total still $20.21 —
// labels and amounts arrived as detached columns, so "Paid via" sat next
// to the shipment amount and $36.51 was lines away. No typing allowed.
check('rotated Amazon detached columns (v8)', [
  'Your order of December 28, 2026 (Order ID 111-5449334-7115469)',
  'Shipment total',
  'Paid via Credit/Debit',
  '20.21',
  '36.51',
  'a m a z o n . c o m',
], { merchant: 'Amazon', amount: 36.51, date: '2026-12-28' });

// Amount column first, labels after; m->rn OCR variant of the logo.
check('rotated Amazon amounts-first, arnazon logo (v8)', [
  '36.51',
  '20.21',
  'Shipment total',
  'Paid via Credit/Debit',
  'Your order of December 28, 2026',
  'arnazon.com/returns',
], { merchant: 'Amazon', amount: 36.51, date: '2026-12-28' });

// Upside-down logo text and o->0 variant still name the company.
check('amaz0n logo variant (v8)', [
  'amaz0n.com',
  'Paid via Credit/Debit',
  '20.21',
  '36.51',
], { merchant: 'Amazon', amount: 36.51 });
check('nozama upside-down logo (v8)', [
  'nozama',
  'Total 12.40',
], { merchant: 'Amazon', amount: 12.40 });

// v11 (Clare v10 device test, Dec 30, 2026): freeze fixed, scan
// completes, but total still $20.21 — OCR grouping put the shipment
// amount on the Paid via line. Paid label anywhere => largest amount,
// excluding insurance/coverage and outliers.
check('paid-via largest wins, insurance excluded (v11)', [
  'amazon.com',
  'Your order of December 28, 2026',
  'Shipment total 20.21',
  'Paid via Credit/Debit 20.21',
  '36.51',
  'Insurance Up to $100.00 included',
], { merchant: 'Amazon', amount: 36.51, date: '2026-12-28' });
check('paid-via amount next line, dot dropped (v11)', [
  'Paid via Credit/Debit:',
  '36 51',
  'Shipment total $20.21',
], { amount: 36.51 });
check('paid-via outlier excluded (v11)', [
  'Paid via Credit/Debit',
  'Shipment total 20.21',
  '36.51',
  'Tracking 9505.13',
], { amount: 36.51 });

console.log(`\n${passed} tests passed`);
