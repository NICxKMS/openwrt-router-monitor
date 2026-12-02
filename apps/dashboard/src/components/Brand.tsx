import { Activity } from 'lucide-react';
export function Brand() {
  return (
    <div className="brand">
      <div className="brand-icon">
        <Activity size={23} strokeWidth={2.6} />
      </div>
      <div>
        <strong>Nicx<span> Monitor</span></strong>
        <small>Network operations</small>
      </div>
    </div>
  );
}
