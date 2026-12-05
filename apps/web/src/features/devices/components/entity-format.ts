import type { EchoEntity } from '@cortecho/shared';

export function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function stateText(entity: EchoEntity): string {
  switch (entity.type) {
    case 'binary_sensor':
    case 'switch':
      return entity.state === null ? 'Unknown' : entity.state ? 'On' : 'Off';
    case 'sensor':
    case 'number':
      return entity.state === null
        ? 'Unknown'
        : `${formatNumber(entity.state)}${entity.unit ? ` ${entity.unit}` : ''}`;
    case 'text_sensor':
      return entity.state === null ? '—' : entity.state || '—';
    case 'select':
      return entity.state ?? '—';
    case 'button':
    case 'service':
      return 'Action';
    case 'light':
      return entity.state
        ? `${entity.state.on ? 'On' : 'Off'} · ${percent(entity.state.brightness)}`
        : 'Unknown';
    case 'media_player':
      return entity.state
        ? `${entity.state.state === 2 ? 'Playing' : 'Idle'} · ${percent(entity.state.volume)}${
            entity.state.muted ? ' · muted' : ''
          }`
        : 'Unknown';
    case 'update':
      // hassmic's progress is percent (0..100), not a fraction.
      return entity.state
        ? entity.state.inProgress
          ? `Installing ${Math.round(entity.state.progress)}%`
          : `${entity.state.currentVersion || '—'} → ${entity.state.latestVersion || '—'}`
        : 'Unknown';
    case 'event':
      return entity.state ? `Last event: ${entity.state}` : 'No events yet';
  }
}
