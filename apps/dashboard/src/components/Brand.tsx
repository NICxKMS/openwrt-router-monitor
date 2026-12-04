import { Activity } from 'lucide-react';
import { currentDashboardChannel, channelEnvironment, environmentLabel } from '../lib/release-channel';
export function Brand() {
  const channel = currentDashboardChannel();
  const environment = channelEnvironment(channel);
  return (
    <div className="brand">
      <div className="brand-icon">
        <Activity size={23} strokeWidth={2.6} />
      </div>
      <div>
        <strong>Nicx<span> Monitor</span></strong>
        <small>{channel && environment ? `${environmentLabel(environment)} · ${channel} dashboard` : 'Network operations · channel unspecified'}</small>
      </div>
    </div>
  );
}
