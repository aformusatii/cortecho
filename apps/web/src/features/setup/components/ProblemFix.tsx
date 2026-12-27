import type { DeviceStatus } from '@cortecho/shared';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { KeyRepairDialog } from './KeyRepairDialog.tsx';

/**
 * Repairs for device problems (spec §5.4): each one opens the step that fixes
 * it. `duplicate-node-name` has no action (the owner must rename the Echo on
 * the Echo itself), so it stays a plain sentence.
 */
export function ProblemFix({ device }: { device: DeviceStatus }) {
  const [repairOpen, setRepairOpen] = useState(false);
  const keyProblem = device.problem === 'encryption-required' || device.problem === 'invalid-key';

  return (
    <>
      {keyProblem && (
        <Button type="button" size="sm" variant="outline" onClick={() => setRepairOpen(true)}>
          Fix
        </Button>
      )}
      {device.problem === 'reply-address-missing' && (
        <Button asChild size="sm" variant="outline">
          <Link to="/settings" search={{ tab: 'general' }} hash="section-network">
            Fix
          </Link>
        </Button>
      )}
      {/* Stay mounted across the transient `connecting` status the restarted
          link reports, so the dialog keeps the key, error and check state. */}
      <KeyRepairDialog device={device} open={repairOpen} onOpenChange={setRepairOpen} />
    </>
  );
}
