import { currentDashboardChannel, channelEnvironment, environmentLabel } from '../lib/release-channel';

export function Brand() {
  const channel = currentDashboardChannel();
  const environment = channelEnvironment(channel);
  return (
    <div className="brand">
      <span className="brand-icon" aria-hidden="true">
        <svg viewBox="0 0 32 32" fill="none" focusable="false">
          <path d="M7 24V8h5l12 16V8" stroke="currentColor" strokeWidth="2.8" strokeLinecap="square" strokeLinejoin="round" />
        </svg>
      </span>
      <div>
        <strong>Nicx<span> Monitor</span></strong>
        <small>{channel && environment ? `${environmentLabel(environment)} · ${channel} build` : 'Build channel unspecified'}</small>
      </div>
    </div>
  );
}
