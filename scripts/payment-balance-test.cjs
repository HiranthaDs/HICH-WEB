const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('../frontend/node_modules/typescript');
const source = fs.readFileSync(require('node:path').join(__dirname, '../frontend/src/lib/paymentPlan.ts'), 'utf8');
const plan = {};
new Function('exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(plan);
let phases = [{ id: 'first', name: 'Advance', amount: 200, paid_amount: 200, is_paid: true }, { id: 'second', name: 'Second', amount: 300, paid_amount: 50 }, { id: 'final', name: 'Final balance', amount: 500, paid_amount: 0 }];
for (const amount of [0, 4, 45, 450, 450.25]) phases = plan.updatePaymentPhaseAmount(phases, 1, amount, 1000);
assert.deepEqual(phases.map(p => p.amount), [200, 450.25, 349.75]);
assert.deepEqual(phases.map(p => p.paid_amount), [200, 50, 0]);
phases = plan.addPaymentPhase(phases, 1000, 'Third', 100);
assert.equal(phases.reduce((sum, p) => sum + p.amount, 0), 1000);
phases = plan.updatePaymentPhaseAmount(phases, 2, 150, 1000);
assert.deepEqual(phases.map(p => p.amount), [200, 450.25, 150, 199.75]);
assert.deepEqual(plan.balancePaymentPlan(phases, 1000), phases);
const invalid = plan.updatePaymentPhaseAmount(phases, 2, 9000, 1000);
assert.equal(invalid[2].amount, 9000);
assert.throws(() => plan.balancePaymentPlan(invalid, 1000), /match/);
assert.throws(() => plan.balancePaymentPlan(plan.updatePaymentPhaseAmount(phases, 1, 25, 1000), 1000), /recorded/);
const spread = plan.updatePaymentPhaseAmount([{ name: 'Second', amount: 100 }, { name: 'Third', amount: 100 }, { name: 'Final balance', amount: 100 }], 0, 250, 300);
assert.equal(spread[0].amount, 250);
assert.equal(Math.round(spread.reduce((sum, p) => sum + p.amount, 0) * 100), 30000);
console.log('PASS: live typing, partial receipts, added stages, cent precision and invalid-save protection');

const pooled = plan.addPaymentPhase([
  { name: 'Advance', amount: 300, paid_amount: 200 },
  { name: 'Final balance', amount: 200 },
], 525, 'Next instalment', 275);
assert.deepEqual(pooled.map(p => p.amount), [249.99, 275, 0.01]);
assert.equal(pooled[0].paid_amount, 200);
assert.deepEqual(plan.balancePaymentPlan(pooled, 525), pooled);
assert.throws(() => plan.addPaymentPhase(pooled, 525, 'Extra', 325), /exceeds/);

const resized = plan.fitPaymentPlanToTotal(phases, 1025.50);
assert.deepEqual(resized.map(p => p.amount), [200, 450.25, 150, 225.25]);
assert.deepEqual(plan.fitPaymentPlanToTotal(resized, 1000), phases);
