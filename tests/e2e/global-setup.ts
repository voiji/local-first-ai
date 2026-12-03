import { assertLeaseHeldByThisRun } from './lease-check';
import { createE2eTempRoot } from './temp-dir';

export default function globalSetup() {
  assertLeaseHeldByThisRun();
  const { drop } = createE2eTempRoot();
  return drop;
}
