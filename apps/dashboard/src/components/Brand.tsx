import { Router } from 'lucide-react';
export function Brand() {
  return (
    <div className="brand">
      <div className="brand-icon">
        <Router size={18} />
      </div>
      <div>
        <strong>Nicx<span> Monitor</span></strong>
        <small>Network workspace</small>
      </div>
    </div>
  );
}
