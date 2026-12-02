import { useEffect, useRef, useState } from 'react';
import { Copy, Plus } from 'lucide-react';
import { ownerApi } from '../lib/client';
import { copyText } from '../lib/async';
import { useMonitor } from '../lib/data';
import { date } from '../lib/model';
import { Button, Dialog, Input } from './ui/primitives';
import { ActionButton, ActionForm, ActionSubmit } from './Actions';

export function Enrollment({secondary=false}:{secondary?:boolean}={}) {
  const { zone } = useMonitor();
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [expires, setExpires] = useState('');
  const dialogVersion = useRef(0);
  const dialogOpen = useRef(false);

  useEffect(
    () => () => {
      dialogVersion.current++;
      dialogOpen.current = false;
    },
    [],
  );

  return (
    <Dialog
      onOpenChange={(open) => {
        dialogVersion.current++;
        dialogOpen.current = open;
        if (!open) {
          setToken('');
          setExpires('');
        }
      }}
      title="Enroll a router"
      description="Create a short-lived, one-use code and enter it in the router's Nicx Monitor setup. The router initiates every connection."
      trigger={
        <Button variant={secondary?"outline":"default"}>
          <Plus size={15} /> Add router
        </Button>
      }
    >
      <ActionForm
        className="stack"
        pending="Creating a one-use enrollment code…"
        success="Enrollment code created. Copy it into the router's local setup before it expires."
        onSubmit={async (_form, action) => {
          const generation = dialogVersion.current;
          const result = await ownerApi('/api/v1/enrollment', { name }, 'POST', action.signal);
          action.signal.throwIfAborted();
          if (!dialogOpen.current || dialogVersion.current !== generation) {
            throw new Error('An enrollment code was created after this dialog closed. Create a fresh code; the unused code will expire automatically.');
          }
          setToken(result.token);
          setExpires(result.expires_at);
        }}
      >
        <label>
          Router name
          <Input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Home · JIDU6111" />
        </label>
        <ActionSubmit variant="default" pendingLabel="Creating code…">Create enrollment code</ActionSubmit>
      </ActionForm>
      {token && (
        <div className="secret">
          <label>
            One-use enrollment code
            <textarea readOnly value={token} />
          </label>
          <ActionButton pendingLabel="Copying code…" successMessage="Enrollment code copied to your clipboard." onAction={() => copyText(token)}>
            <Copy size={14} /> Copy code
          </ActionButton>
          <p>
            Expires {date(expires, zone, true)}. Keep this code private — it is shown only in this open dialog. Enter it in LuCI → Services → Nicx
            Telemetry to pair your router.
          </p>
        </div>
      )}
    </Dialog>
  );
}
