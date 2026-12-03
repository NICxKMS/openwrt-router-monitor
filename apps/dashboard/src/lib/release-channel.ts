export type DashboardChannel = 'alpha' | 'beta' | 'stable';
export type TelemetryEnvironment = 'beta' | 'production';

export function dashboardChannel(value: unknown): DashboardChannel | null {
  return value === 'alpha' || value === 'beta' || value === 'stable' ? value : null;
}

export function channelEnvironment(channel: DashboardChannel | null): TelemetryEnvironment | null {
  return channel === null ? null : channel === 'stable' ? 'production' : 'beta';
}

export function environmentOrigin(environment: TelemetryEnvironment): string {
  return environment === 'beta' ? 'https://beta.router.nicx.me' : 'https://router.nicx.me';
}

export function environmentLabel(environment: TelemetryEnvironment): string {
  return environment === 'beta' ? 'Beta' : 'Production';
}

export function parseEnvironmentMarker(value: unknown): TelemetryEnvironment | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return record.schema_version === 2 && (record.environment === 'beta' || record.environment === 'production')
    ? record.environment : null;
}

export const currentDashboardChannel = () => dashboardChannel(import.meta.env.VITE_MONITOR_CHANNEL);
