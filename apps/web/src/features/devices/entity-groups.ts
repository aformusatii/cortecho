import type { EchoEntity, EchoEntityCategory } from '@cortecho/shared';

/**
 * The Echo settings groups from docs/home-assistant-parity.md §2. The media
 * player is shown with the sound controls; R9's events and read-only sensors
 * have their own groups now, so nothing sits in Other by accident. Anything
 * unknown lands in Other, never hidden.
 */
export const ENTITY_GROUP_ORDER = [
  'Sound and media',
  'Lights',
  'Timers',
  'Buttons and sounds',
  'Bluetooth',
  'Drop In',
  'Multi-Echo',
  'Experimental',
  'System',
  'Other',
] as const;

export type EntityGroup = (typeof ENTITY_GROUP_ORDER)[number];

const GROUP_BY_OBJECT_ID: Record<string, EntityGroup> = {
  media_player: 'Sound and media',
  mute: 'Sound and media',
  do_not_disturb: 'Sound and media',
  wake_sound: 'Sound and media',
  equalizer_bass: 'Sound and media',
  equalizer_mid: 'Sound and media',
  equalizer_treble: 'Sound and media',
  assistant_volume: 'Sound and media',
  sounds_volume: 'Sound and media',
  timer_volume: 'Sound and media',
  call_volume: 'Sound and media',

  light_ring: 'Lights',
  light_ring_fill: 'Lights',
  light_ring_rotation: 'Lights',
  light_ring_leds: 'Lights',
  led_auto_brightness: 'Lights',
  led_brightness: 'Lights',
  adaptive_brightness: 'Lights',
  screen_brightness: 'Lights',
  adaptive_brightness_adjustment: 'Lights',
  illuminance: 'Lights',

  timer_ringing: 'Timers',
  ringing_timers: 'Timers',
  next_timer_name: 'Timers',
  next_timer: 'Timers',
  next_timer_length: 'Timers',
  stop_ringing: 'Timers',

  sound: 'Buttons and sounds',
  button: 'Buttons and sounds',
  wake_word: 'Buttons and sounds',
  last_request_whispered: 'Buttons and sounds',
  last_heard: 'Buttons and sounds',
  last_reply: 'Buttons and sounds',

  bluetooth_pairing: 'Bluetooth',
  bluetooth_speaker_search: 'Bluetooth',
  play_on_bluetooth_speaker: 'Bluetooth',
  bluetooth_speaker: 'Bluetooth',
  bluetooth_speaker_delay: 'Bluetooth',

  drop_in: 'Drop In',
  drop_in_with: 'Drop In',
  end_drop_in: 'Drop In',
  drop_in_result: 'Drop In',

  arbitration_key: 'Multi-Echo',
  arbitration_peers: 'Multi-Echo',

  wifi_motion: 'Experimental',
  wifi_motion_sensitivity: 'Experimental',

  firmware: 'System',
  identify: 'System',
  restart: 'System',
  factory_reset: 'System',
  web_ui_address: 'System',
  sendspin_pairing_token: 'System',
};

export function entityGroup(entity: EchoEntity): EntityGroup {
  return GROUP_BY_OBJECT_ID[entity.objectId] ?? 'Other';
}

const CATEGORY_ORDER: Record<EchoEntityCategory, number> = {
  none: 0,
  config: 1,
  diagnostic: 2,
};

export function sortEntities(entities: EchoEntity[]): EchoEntity[] {
  return [...entities].sort((a, b) => {
    const category = CATEGORY_ORDER[a.entityCategory] - CATEGORY_ORDER[b.entityCategory];
    if (category !== 0) return category;
    const name = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    if (name !== 0) return name;
    return a.objectId.localeCompare(b.objectId);
  });
}

export function groupEntities(entities: EchoEntity[]): { group: EntityGroup; entities: EchoEntity[] }[] {
  const grouped = new Map<EntityGroup, EchoEntity[]>();
  for (const entity of entities) {
    const group = entityGroup(entity);
    grouped.set(group, [...(grouped.get(group) ?? []), entity]);
  }
  return ENTITY_GROUP_ORDER.flatMap((group) => {
    const members = grouped.get(group);
    return members && members.length > 0 ? [{ group, entities: sortEntities(members) }] : [];
  });
}
