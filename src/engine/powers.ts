export type Power = 'germany' | 'ussr' | 'japan' | 'uk' | 'usa';
export type Owner = Power | 'neutral';
export type Team = 'axis' | 'allies';

export const TURN_ORDER: readonly Power[] = ['germany', 'ussr', 'japan', 'uk', 'usa'];

export const TEAM: Record<Power, Team> = {
  germany: 'axis',
  japan: 'axis',
  ussr: 'allies',
  uk: 'allies',
  usa: 'allies',
};

export const POWER_NAME: Record<Power, string> = {
  germany: 'Germany',
  ussr: 'Soviet Union',
  japan: 'Japan',
  uk: 'United Kingdom',
  usa: 'United States',
};

export const isPower = (o: Owner): o is Power => o !== 'neutral';
export const allied = (a: Owner, b: Owner) => isPower(a) && isPower(b) && TEAM[a] === TEAM[b];
export const hostile = (a: Owner, b: Owner) => isPower(a) && isPower(b) && TEAM[a] !== TEAM[b];
