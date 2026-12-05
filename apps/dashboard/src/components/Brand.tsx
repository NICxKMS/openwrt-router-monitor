import { currentDashboardChannel, channelEnvironment, environmentLabel } from '../lib/release-channel';

export function Brand() {
  const channel = currentDashboardChannel();
  const environment = channelEnvironment(channel);
  return (
    <div className="brand">
      <span className="brand-icon" aria-hidden="true">
        <svg viewBox="0 0 28 28" fill="none">
          <path d="M4 20V8h4l10 12h6V8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="square" strokeLinejoin="round" />
          <path d="M4 24h20M4 4h20" stroke="currentColor" strokeWidth="1" opacity=".55" />
          <circle cx="24" cy="4" r="1.5" fill="currentColor" />
        </svg>
      </span>
      <div>
        <strong>Nicx<span> Monitor</span></strong>
        <small>{channel && environment ? `${environmentLabel(environment)} · ${channel} dashboard` : 'Network operations · channel unspecified'}</small>
      </div>
    </div>
  );
}
