import { describe, expect, it } from 'vitest';
import { dashboardChannel, channelEnvironment, environmentOrigin, parseEnvironmentMarker } from './release-channel';

describe('release channel presentation', () => {
  it.each([['alpha','beta','https://beta.router.nicx.me'],['beta','beta','https://beta.router.nicx.me'],['stable','production','https://router.nicx.me']] as const)(
    'maps %s to %s', (channel, environment, origin) => {
      expect(channelEnvironment(dashboardChannel(channel))).toBe(environment);
      expect(environmentOrigin(environment)).toBe(origin);
    }
  );
  it.each([undefined, '', 'Beta', 'v2.0.0-beta.1', 'production', 'beta-other'])('does not infer a channel from %s', value => {
    expect(channelEnvironment(dashboardChannel(value))).toBeNull();
  });
  it('only accepts the explicit versioned environment marker', () => {
    expect(parseEnvironmentMarker({schema_version:2, environment:'beta'})).toBe('beta');
    expect(parseEnvironmentMarker({schema_version:2, environment:'production'})).toBe('production');
    for (const value of [null, [], {}, {schema_version:1,environment:'beta'}, {schema_version:2,environment:'stable'}, {schema_version:'2',environment:'beta'}])
      expect(parseEnvironmentMarker(value)).toBeNull();
  });
});
