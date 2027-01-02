import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PRINT_ROUTE,
  dispatchPrintRoute,
  plainBillPrintOptions,
  printRouteNeedsShelfLocation,
} from './printRouting.js';

test('plain A6/K80 routes never load shelf locations or overlay them', async () => {
  for (const route of [PRINT_ROUTE.PLAIN_BILL, PRINT_ROUTE.PLAIN_ECOM]) {
    const calls = [];
    const result = await dispatchPrintRoute(route, {
      plain: async () => {
        calls.push('plain-print-with-customer-alert-and-note');
        return 'printed';
      },
      withLocation: async () => {
        calls.push('load-shelf-location-and-overlay');
        return 'location';
      },
    });
    assert.equal(result, 'printed');
    assert.deepEqual(calls, ['plain-print-with-customer-alert-and-note']);
    assert.equal(printRouteNeedsShelfLocation(route), false);
  }

  assert.deepEqual(plainBillPrintOptions('A6'), {
    printSize: 'A6',
    locationPreview: false,
  });
  assert.deepEqual(plainBillPrintOptions('K80'), {
    printSize: 'K80',
    locationPreview: false,
  });
});

test('explicit location routes still load shelf locations and overlay', async () => {
  for (const route of [PRINT_ROUTE.LOCATION_BILL, PRINT_ROUTE.LOCATION_ECOM]) {
    const calls = [];
    const result = await dispatchPrintRoute(route, {
      plain: async () => {
        calls.push('plain');
        return 'plain';
      },
      withLocation: async () => {
        calls.push('load-shelf-location-and-overlay');
        return 'location';
      },
    });
    assert.equal(result, 'location');
    assert.deepEqual(calls, ['load-shelf-location-and-overlay']);
    assert.equal(printRouteNeedsShelfLocation(route), true);
  }
});
