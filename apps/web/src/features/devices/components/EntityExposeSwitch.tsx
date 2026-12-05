import { Switch } from '@/components/ui/switch.tsx';
import { useSetEntityExposure } from '../api/entities.queries.ts';

/**
 * R7: the owner's "Expose to voice" switch (Home Assistant's Expose). The
 * state comes from the server's effective value; nothing is optimistic.
 */
export function EntityExposeSwitch({
  deviceId,
  objectId,
  name,
  exposed,
  disabled = false,
}: {
  deviceId: number;
  objectId: string;
  name: string;
  exposed: boolean;
  disabled?: boolean;
}) {
  const mutation = useSetEntityExposure(deviceId);
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <Switch
        aria-label={`Expose ${name} to voice`}
        checked={exposed}
        disabled={disabled || mutation.isPending}
        onCheckedChange={(next) => mutation.mutate({ objectId, exposed: next })}
      />
      <span>Expose to voice</span>
      {mutation.isError && (
        <span role="alert" className="text-xs font-medium text-destructive">
          {mutation.error.message}
        </span>
      )}
    </div>
  );
}
