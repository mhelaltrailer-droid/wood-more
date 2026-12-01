const path = require('path');
const {
  ioPickMonthlyChecklistInvoice,
  IO_STATUS,
} = require(path.join(__dirname, '..', 'invoices_owner.js'));

function assert(cond, message) {
  if (!cond) {
    console.error('FAIL:', message);
    process.exitCode = 1;
  } else {
    console.log('ok:', message);
  }
}

const final04 = {
  id: 10,
  status: IO_STATUS.APPROVED,
  extract_number: 'final 04',
  created_at: '2026-11-10T10:00:00.000Z',
  sent_to_client: true,
};
const unnumberedLater = {
  id: 11,
  status: IO_STATUS.PENDING_OM,
  extract_number: '',
  created_at: '2026-11-20T10:00:00.000Z',
  sent_to_client: false,
};
const olderDraft = {
  id: 9,
  status: IO_STATUS.PENDING_QS,
  extract_number: null,
  created_at: '2026-11-01T10:00:00.000Z',
};

const picked = ioPickMonthlyChecklistInvoice([unnumberedLater, olderDraft, final04]);
assert(picked && picked.id === 10, 'November CAR SHADE card uses approved numbered final 04');
assert(
  ioPickMonthlyChecklistInvoice([unnumberedLater]).id === 11,
  'a single unnumbered extract is still shown when it is the only one',
);

const twoApproved = ioPickMonthlyChecklistInvoice([
  { id: 1, status: IO_STATUS.APPROVED, extract_number: 'final 01', created_at: '2026-11-02T00:00:00.000Z' },
  { id: 2, status: IO_STATUS.APPROVED, extract_number: 'final 02', created_at: '2026-11-18T00:00:00.000Z' },
]);
assert(twoApproved.id === 2, 'two approved numbered extracts: the later one stays on the card');

if (process.exitCode) process.exit(process.exitCode);
console.log('RESULT: PASS');
