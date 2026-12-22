export type VfxEventKind =
  | 'steal'
  | 'destroy'
  | 'exile'
  | 'counter'
  | 'combat_damage'
  | 'life_gain'
  | 'life_loss'
  | 'summon'
  | 'token'
  | 'buff'
  | 'bounce'
  | 'mill'
  | 'ramp'
  | 'commander_cast';

export interface VfxEvent {
  id: string;
  kind: VfxEventKind;
  label: string;
  detail?: string;
  sourceInstanceId?: string;
  sourcePlayerId?: string;
  targetInstanceId?: string;
  targetPlayerId?: string;
  amount?: number;
  createdAt: number;
}

export type CardVfxPulse =
  | 'steal'
  | 'destroy'
  | 'exile'
  | 'summon'
  | 'damage'
  | 'buff'
  | 'counter';

export interface GameVfxState {
  events: VfxEvent[];
  cardPulses: Record<string, CardVfxPulse>;
  playerLifeDeltas: Record<string, { delta: number; id: string }>;
  dismissEvent: (id: string) => void;
}

export interface VfxDiffResult {
  events: VfxEvent[];
  cardPulses: Record<string, CardVfxPulse>;
  playerLifeDeltas: Record<string, { delta: number; id: string }>;
}
