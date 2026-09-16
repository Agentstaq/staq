import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { applyPercentRule, isDust, convertUsdToTokenBaseUnits } from './math';

test('applyPercentRule calculates correctly and rounds down', () => {
    // 1000 bps = 10%
    const rate = 1000n;
    // $15.55 = 15,550,000 micros
    const amount = 15550000n;
    
    // 10% of 15,550,000 = 1,555,000
    const saved = applyPercentRule(amount, rate);
    assert.equal(saved, 1555000n);
});

test('isDust correctly identifies amounts below 1 cent', () => {
    // 1 cent = 10,000 micros
    assert.equal(isDust(9999n), true);
    assert.equal(isDust(10000n), false);
    assert.equal(isDust(50000n), false);
});

test('convertUsdToTokenBaseUnits converts with extreme precision', () => {
    // $20 = 20,000,000 micros
    const usd = 20_000_000n;
    
    // ETH Price = $3000 = 3000 * 10^8 (chainlink)
    const ethPrice = 3000_00000000n;
    const priceDecimals = 8;
    const tokenDecimals = 18; // ETH
    
    const tokens = convertUsdToTokenBaseUnits(usd, ethPrice, priceDecimals, tokenDecimals);
    // 20 / 3000 = 0.006666... ETH
    // = 6666666666666666 wei (rounded down)
    assert.equal(tokens, 6666666666666666n);
});
