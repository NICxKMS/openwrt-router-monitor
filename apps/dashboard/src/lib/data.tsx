import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { db } from './client';
import { actionError, withTimeout } from './async';
import { snapshotAnchor, snapshotRange, nowRange, summaryRefreshBucket, historyResolution, mergeHistoryTail, freshnessCadence, readPreference, timeRangeKey, writePreference, routerTimezone, resolveTimezone, type AlertRecord, type Device, type Sample, type TimeRange } from './model';

interface Store {
  session: Session;
  devices: Device[];
  device: Device | null;
  selectDevice: (id: string) => void;
  latest: Sample | null;
  liveLatest: Sample | null;
  range: TimeRange;
  snapshotAnchor?: number | null;
  setRange: (r: TimeRange) => void;
  paused: boolean;
  setPaused: (p: boolean) => void;
  zone: string;
  zoneSelection: string;
  routerZone: string | null;
  setZone: (z: string) => void;
  theme: string;
  setTheme: (t: string) => void;
  refreshSeconds: number;
  setRefreshSeconds: (n: number) => void;
  tick: number;
  refreshAt: number;
  refresh: (forceDevices?: boolean) => void;
  refreshAlerts: () => void;
  manualRefresh: () => Promise<void>;
  lastRefreshAt: string | null;
  error: string;
  transport: string;
  history: Sample[];
  openAlerts: AlertRecord[];
  alertsAvailable: boolean;
  loading: boolean;
}

interface Registry {
  epoch: number;
  track: (id: string, promise: Promise<void>) => void;
}

const EMPTY_HISTORY:Sample[]=[];
const Context = createContext<Store | null>(null);
const QueryContext = createContext<Registry | null>(null);

export const useMonitor = () => {
  const v = useContext(Context);
  if (!v) throw new Error('Monitor context required');
  return v;
};

function sameSnapshot(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

// Realtime can deliver an older update after a newer HTTP snapshot.
function currentEvent(candidate: Sample, previous: Sample | null): boolean {
  if (!previous) return true;
  const nextTime = Date.parse(candidate.received_at ?? '');
  const previousTime = Date.parse(previous.received_at ?? '');
  if (!Number.isFinite(nextTime) || !Number.isFinite(previousTime) || nextTime < previousTime) return false;
  return candidate.boot_id !== previous.boot_id || Number(candidate.seq) >= Number(previous.seq);
}

export function MonitorProvider({ session, children }: { session: Session; children: ReactNode }) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [selected, setSelected] = useState(() => readPreference('device', ''));
  const [latest, setLatest] = useState<Sample | null>(null);
  const [latestDevice, setLatestDevice] = useState('');
  const [snapshot, setSnapshot] = useState<Sample | null>(null);
  const [dataRange, setDataRange] = useState('');
  const [history, setHistory] = useState<Sample[]>([]);
  const [openAlerts, setOpenAlerts] = useState<AlertRecord[]>([]);
  const [alertsDevice,setAlertsDevice]=useState('');
  const alertCache=useRef<{key:string;epoch:number;manual:number;at:number;rows:AlertRecord[]}|null>(null);
  const beta=import.meta.env.VITE_MONITOR_CHANNEL==='beta';
  const [selectedRange, setRange] = useState<TimeRange>(() => {
    const stored = readPreference<TimeRange | null>(beta?'beta-range':'range', null);
    return stored && typeof stored.hours === 'number' && Number.isFinite(Date.parse(stored.from)) && Number.isFinite(Date.parse(stored.to))
      ? stored
      : nowRange();
  });
  const [paused, setPaused] = useState(false);
  const [refreshSeconds, setRefreshState] = useState(() => readPreference('refresh-seconds', 30));
  const [zoneSelection, setZoneState] = useState(() => readPreference('zone-selection', 'router'));
  const [theme, setThemeState] = useState(() => readPreference('theme', 'dark'));
  const [tick, setTick] = useState(0);
  const [refreshAt, setRefreshAt] = useState(Date.now);
  const [manualEpoch, setManualEpoch] = useState(0);
  const [alertEpoch, setAlertEpoch] = useState(0);
  const [deviceEpoch, setDeviceEpoch] = useState(0);
  const [historyRetry, setHistoryRetry] = useState(0);
  const [deviceError, setDeviceError] = useState('');
  const [metricError, setMetricError] = useState('');
  const [loading, setLoading] = useState(true);
  const [transport, setTransport] = useState('Connecting');
  const [lastRefreshAt, setLastRefreshAt] = useState<string | null>(null);
  const running = useRef(new Map<string, Promise<void>>());
  const waiters = useRef<{ resolve: () => void; reject: (error: Error) => void }[]>([]);
  const pendingManual = useRef(0);
  const loadedWindowRef = useRef('');
  const loadedDevicesFor = useRef('');
  const retryDeviceRead = useRef(false);
  const retryHistoryRead = useRef(false);
  const lastAutomaticRefresh = useRef<number | null>(null);
  const historyCache = useRef<{key:string;rows:Sample[];to:number;readTo:number;fullAt:number;manualEpoch:number;resolution:number;snapshot:Sample|null;checkedLatest:Sample|null}|null>(null);
  const lastLatest=useRef<{deviceId:string;sample:Sample}|null>(null);
  const realtimeLatest=useRef<{deviceId:string;sample:Sample}|null>(null);

  const track = useCallback((id: string, promise: Promise<void>) => {
    running.current.set(id, promise);
    const done = () => {
      if (running.current.get(id) === promise) running.current.delete(id);
    };
    void promise.then(done, done);
  }, []);

  const registry = useMemo(() => ({ epoch: manualEpoch, track }), [manualEpoch, track]);
  const refresh = useCallback((forceDevices = false) => {
    if (forceDevices || retryDeviceRead.current) setDeviceEpoch((n) => n + 1);
    if (retryHistoryRead.current) setHistoryRetry((n) => n + 1);
    setRefreshAt(Date.now());
    setTick((t) => t + 1);
  }, []);
  const refreshAlerts = useCallback(() => {
    setAlertEpoch((n) => n + 1);
    refresh();
  }, [refresh]);
  const poll = useCallback((force = false) => {
    // A single committed batch can generate several Realtime events. Bound
    // expensive history/device/alert refreshes to the selected cadence.
    if (pendingManual.current !== 0) return;
    const now = Date.now();
    if (!force && lastAutomaticRefresh.current !== null &&
        now >= lastAutomaticRefresh.current &&
        now - lastAutomaticRefresh.current < refreshSeconds * 1000 - 100) return;
    lastAutomaticRefresh.current = now;
    refresh();
  }, [refresh, refreshSeconds]);
  const manualRefresh = useCallback(
    () =>
      new Promise<void>((resolve, reject) => {
        pendingManual.current += 1;
        const now=Date.now();
        lastAutomaticRefresh.current = now;
        setRefreshAt(now);
        waiters.current.push({ resolve, reject });
        setManualEpoch((n) => n + 1);
        setTick((t) => t + 1);
      }),
    [],
  );

  useEffect(() => writePreference(beta?'beta-range':'range', selectedRange), [beta,selectedRange]);
  const device = useMemo(() => devices.find((d) => d.id === selected) || devices[0] || null, [devices, selected]);
  const anchor=beta?snapshotAnchor(device):null;
  const range=useMemo(()=>beta&&selectedRange.live
    ? snapshotRange(anchor??Date.parse(selectedRange.to),selectedRange.hours)
    :selectedRange,[beta,anchor,selectedRange]);
  const activeRange = useMemo(() => (range.live ? nowRange(range.hours) : range), [range, tick]);
  const rangeKey = timeRangeKey(range);
  const visible = useRef(document.visibilityState !== 'hidden');
  // Background ticks advance live reads. Frozen reads retry only after an initial failure.
  const liveTick = range.live ? tick : 0;
  const metricRetry = range.live ? 0 : historyRetry;
  const deviceReadBucket=range.live?summaryRefreshBucket(refreshAt,60):0;

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    writePreference('theme', theme);
  }, [theme]);

  useEffect(() => {
    retryDeviceRead.current = false;
    let active = true;
    const controller=new AbortController();
    const request=db!
        .from('devices')
        .select('id,name,model,created_at,last_seen_at,last_boot_id,revoked_at,dropped_samples,dropped_logs,storage_degraded_at,storage_mode,notification_enabled_at,config')
        .order('created_at');
    const work = withTimeout(typeof request.abortSignal==='function'?request.abortSignal(controller.signal):request)
      .then(({ data, error }) => {
        if (!active) throw new Error('Refresh superseded by a newer request.');
        if (error) {
          setDeviceError(error.message);
          throw new Error(error.message);
        }
        loadedDevicesFor.current = session.user.id;
        const nextDevices = (data as Device[]) || [];
        setDevices((prev) => (sameSnapshot(prev, nextDevices) ? prev : nextDevices));
        setDeviceError('');
      })
      .catch((error) => {
        if (active) {
          retryDeviceRead.current = !range.live && loadedDevicesFor.current !== session.user.id;
          setDeviceError(actionError(error));
        }
        throw error;
      })
      .finally(() => {
        controller.abort();
        if (active) setLoading(false);
      });
    track('core-devices', work);
    void work.catch(() => {});
    return () => {
      active = false;
      controller.abort();
    };
  }, [session.user.id, deviceReadBucket, deviceEpoch, manualEpoch, range.live, track]);

  // Coalesce polling fallback with Realtime/manual refreshes so they never double-fetch back to back.
  useEffect(() => {
    const change = () => {
      visible.current = document.visibilityState !== 'hidden';
      if (visible.current && !paused && !beta) poll(true);
    };
    document.addEventListener('visibilitychange', change);
    const timer =
      !paused && !beta
        ? setInterval(() => {
            if (visible.current) poll();
          }, refreshSeconds * 1000)
        : undefined;
    return () => {
      if (timer !== undefined) clearInterval(timer);
      document.removeEventListener('visibilitychange', change);
    };
  }, [beta, paused, poll, refreshSeconds, tick]);

  useEffect(() => {
    retryHistoryRead.current = false;
    if (!device) {
      setLatest(null);
      setHistory([]);
      setOpenAlerts([]);
      setAlertsDevice('');
      loadedWindowRef.current = '';
      historyCache.current=null;
      alertCache.current=null;
      return;
    }
    const windowKey = `${device.id}:${rangeKey}`;
    let active = true;
    const controller=new AbortController();
    // Cancel stale network reads when changing device/window or unmounting.
    const cancellable=<T extends PromiseLike<unknown>>(request:T):T=>{
      const builder=request as T & {abortSignal?:(signal:AbortSignal)=>T};
      return typeof builder.abortSignal==='function'?builder.abortSignal(controller.signal):request;
    };
    const query = async () => {
      try {
        const current = range.live ? nowRange(range.hours) : range;
        const fromMs=Date.parse(current.from),toMs=Date.parse(current.to);
        const cache=historyCache.current;
        const resolution=historyResolution(fromMs,toMs,Date.now());
        const tailStart=cache?Math.max(fromMs,Math.floor((cache.readTo-2*resolution*1000)/(resolution*1000))*resolution*1000):fromMs;
        // Reconcile the whole window every five minutes, on explicit refresh,
        // or on a device/window switch, to recover delayed observations.
        const frozen=!range.live&&cache?.key===windowKey&&cache.manualEpoch===manualEpoch;
        const incremental=range.live&&range.hours>3&&range.hours<=720&&cache?.key===windowKey&&cache.manualEpoch===manualEpoch&&cache.resolution===resolution&&
          toMs>=cache.to&&Date.now()>=cache.fullAt&&Date.now()-cache.fullAt<300000&&tailStart>fromMs&&tailStart<toMs&&
          cache.rows.length>0&&cache.rows.every(row=>Number.isFinite(Date.parse(String(row.bucket))));
        const historyArgs={p_device_id:device.id,p_from:current.from,p_to:current.to};
        const readHistory=async()=>{
          const result:Sample[]=[];
          const pageSize=1000;
          // A fixed interval is shared across pages. Read each page in server order.
          for(let offset=0;offset<10000;offset+=pageSize){
            controller.signal.throwIfAborted();
            const request=incremental
              ?db!.rpc('history_tail',{...historyArgs,p_tail_from:new Date(tailStart).toISOString()})
              :db!.rpc(beta?'history_frozen':'history',historyArgs);
            const paged=typeof request.range==='function';
            const ordered=typeof request.order==='function'?request.order('bucket',{ascending:true}):request;
            const page=await cancellable(paged?ordered.range(offset,offset+pageSize-1):ordered);
            if(page.error)return {data:null,error:page.error};
            const rows=(page.data||[]) as Sample[];
            result.push(...rows);
            if(!paged||rows.length<pageSize)return {data:result,error:null};
          }
          throw new Error("History exceeds the supported observation limit. Select a shorter window.");
        };
        // Only serialize reads for a previously stale router with a rolling
        // rollup window. A healthy router keeps the parallel request path.
        const previous=lastLatest.current?.deviceId===device.id?lastLatest.current.sample:null;
        const previousAt=Date.parse(previous?.received_at??'');
        const checkStale=range.live&&range.hours>3&&range.hours<=720&&
          Number.isFinite(previousAt)&&Date.now()-previousAt>freshnessCadence(device.config,previous).deadlineMs;
        const event=realtimeLatest.current;
        realtimeLatest.current=null;
        const latestRequest=Promise.resolve(range.live&&!checkStale&&pendingManual.current===0&&event?.deviceId===device.id&&currentEvent(event.sample,lastLatest.current?.deviceId===device.id?lastLatest.current.sample:null)
          ?Promise.resolve({data:event.sample,error:null})
          :cancellable(db!.from('device_latest').select('*').eq('device_id',device.id).maybeSingle()));
        const canReuse=checkStale&&cache?.key===windowKey&&cache.manualEpoch===manualEpoch&&cache.resolution===resolution&&
          toMs>=cache.to&&Date.now()>=cache.fullAt&&Date.now()-cache.fullAt<300000&&
          cache.rows.every(row=>Number.isFinite(Date.parse(String(row.bucket))));
        let reusedLive=false;
        let checkedLatest:Sample|null=null;
        const historyRequest=frozen&&cache?Promise.resolve({data:cache.rows,error:null}):
          checkStale?latestRequest.then(result=>{
            controller.signal.throwIfAborted();
            if(result.error)return {data:null,error:result.error};
            checkedLatest=result.data as Sample|null;
            // The marker comes only from an actual history read started after
            // this latest-state check, not from an earlier parallel request.
            if(canReuse&&cache?.checkedLatest&&checkedLatest&&sameSnapshot(cache.checkedLatest,checkedLatest)){
              reusedLive=true;
              return {data:cache.rows.filter(row=>{
                const at=Date.parse(String(row.bucket));return at>=fromMs&&at<toMs;
              }),error:null};
            }
            return readHistory();
          }):readHistory();
        const cachedAlerts=alertCache.current;
        const reuseAlerts=cachedAlerts?.key===windowKey&&cachedAlerts.epoch===alertEpoch&&cachedAlerts.manual===manualEpoch&&Date.now()>=cachedAlerts.at&&Date.now()-cachedAlerts.at<60000;
        const alertsRequest=reuseAlerts?Promise.resolve({data:cachedAlerts.rows,error:null}):cancellable(db!
          .from('alerts')
          .select('id,device_id,rule_key,severity,message,opened_at,resolved_at,acknowledged_at')
          .eq('device_id',device.id).is('resolved_at',null).order('opened_at',{ascending:false}).limit(25));
        const [latestResult, historyResult, snapshotResult, alertsResult] = await withTimeout(
          Promise.all([
            latestRequest,
            historyRequest,
            range.live
              ? Promise.resolve({ data: null, error: null })
              : frozen&&cache?Promise.resolve({data:cache.snapshot,error:null}):cancellable(db!.rpc('historical_snapshot',{p_device_id:device.id,p_from:range.from,p_to:range.to})),
            alertsRequest,
          ]),
        );
        if(active&&alertsResult.error){setAlertsDevice('');alertCache.current=null;}
        const error = latestResult.error || historyResult.error || snapshotResult.error;
        if (error) throw new Error(error.message);
        if (!active) throw new Error('Refresh superseded by a newer request.');
        loadedWindowRef.current = windowKey;
        setMetricError('');
        setLatestDevice(device.id);
        const nextSnapshot = snapshotResult.data as Sample | null;
        setSnapshot((prev) => (sameSnapshot(prev, nextSnapshot) ? prev : nextSnapshot));
        setDataRange(rangeKey);
        const nextLatest = latestResult.data as Sample | null;
        lastLatest.current=nextLatest?{deviceId:device.id,sample:nextLatest}:null;
        setLatest((prev) => (sameSnapshot(prev, nextLatest) ? prev : nextLatest));
        const receivedHistory=(historyResult.data||[]) as Sample[];
        const nextHistory=incremental&&!reusedLive&&cache
          ?mergeHistoryTail(cache.rows,receivedHistory,fromMs,tailStart)
          :receivedHistory;
        historyCache.current={key:windowKey,rows:nextHistory,to:toMs,readTo:reusedLive&&cache?cache.readTo:toMs,fullAt:(incremental||frozen||reusedLive)&&cache?cache.fullAt:Date.now(),manualEpoch,resolution,snapshot:nextSnapshot,checkedLatest};
        setHistory((prev) => (sameSnapshot(prev, nextHistory) ? prev : nextHistory));
        if(alertsResult.error){
          setAlertsDevice('');alertCache.current=null;
          // Keep valid history/latest data visible even when the independent alert read fails.
          setMetricError(alertsResult.error.message);
          throw new Error(alertsResult.error.message);
        }
        const alertRows = Array.isArray(alertsResult.data) ? (alertsResult.data as AlertRecord[]) : [];
        const nextAlerts = alertRows.filter((a) => a && typeof a.id === 'string' && a.device_id===device.id && !a.resolved_at);
        if(!reuseAlerts)alertCache.current={key:windowKey,epoch:alertEpoch,manual:manualEpoch,at:Date.now(),rows:nextAlerts};
        setAlertsDevice(device.id);
        setOpenAlerts((prev) => (sameSnapshot(prev, nextAlerts) ? prev : nextAlerts));
        setLastRefreshAt(new Date().toISOString());
      } catch (error) {
        if (active) {
          retryHistoryRead.current = !range.live && loadedWindowRef.current !== windowKey;
          setAlertsDevice('');
          alertCache.current=null;
          setMetricError(actionError(error));
        }
        throw error;
      }
    };
    const work = query().finally(()=>controller.abort());
    track('core-metrics', work);
    void work.catch(() => {});
    return () => {
      active = false;
      controller.abort();
    };
  }, [device?.id, liveTick, metricRetry, range, rangeKey, manualEpoch, alertEpoch, track]);

  // Child query effects and the core effects above register their real promises before this effect.
  useEffect(() => {
    if (!manualEpoch || !waiters.current.length) return;
    const requests = waiters.current.splice(0);
    void Promise.allSettled([...running.current.values()]).then((results) => {
      pendingManual.current -= requests.length;
      const failure = results.find((result) => result.status === 'rejected');
      if (failure?.status === 'rejected') {
        for (const request of requests) request.reject(new Error(actionError(failure.reason)));
      } else {
        setLastRefreshAt(new Date().toISOString());
        for (const request of requests) request.resolve();
      }
    });
  }, [manualEpoch]);

  useEffect(() => {
    if (!device || paused || beta) return;
    let channel: ReturnType<NonNullable<typeof db>['channel']> | null = null;
    const connect = () => {
      if (document.visibilityState === 'hidden') return;
      channel = db!
        .channel('latest:' + device.id)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'device_latest', filter: `device_id=eq.${device.id}` }, (payload) => {
          const row=payload?.new as (Sample&{device_id?:string})|undefined;
          if(row?.device_id===device.id&&typeof row.boot_id==='string'&&Number.isSafeInteger(row.seq)&&typeof row.received_at==='string'&&currentEvent(row,realtimeLatest.current?.deviceId===device.id?realtimeLatest.current.sample:null)){
            realtimeLatest.current={deviceId:device.id,sample:row};
          }
          poll();
        })
        .subscribe((status) => setTransport(status === 'SUBSCRIBED' ? `Live + ${refreshSeconds}s sync` : `${refreshSeconds}s polling`));
    };
    const visibility = () => {
      if (channel) {
        void db!.removeChannel(channel);
        channel = null;
      }
      if (document.visibilityState !== 'hidden') connect();
      else setTransport('Hidden tab · paused');
    };
    connect();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      if (channel) void db!.removeChannel(channel);
    };
  }, [beta, device?.id, paused, poll, refreshSeconds]);

  const selectDevice = useCallback((id: string) => {
    setSelected(id);
    writePreference('device', id);
  }, []);

  const setRefreshSeconds = useCallback((n: number) => {
    setRefreshState(n);
    writePreference('refresh-seconds', n);
  }, []);

  const setZone = useCallback((z: string) => {
    setZoneState(z);
    writePreference('zone-selection', z);
  }, []);

  const scopedLiveLatest = latestDevice === device?.id ? latest : null;
  const routerZone = routerTimezone(scopedLiveLatest);
  const zone = resolveTimezone(zoneSelection,routerZone);
  const scopedLatest = latestDevice === device?.id ? (range.live ? latest : dataRange === rangeKey ? snapshot : null) : null;
  const scopedHistory = latestDevice === device?.id && dataRange === rangeKey ? history : EMPTY_HISTORY;
  const scopedAlerts = useMemo(() => device ? openAlerts.filter(alert=>alert.device_id===device.id) : [], [device?.id,openAlerts]);
  const alertsAvailable=Boolean(device&&alertsDevice===device.id);

  const value: Store = useMemo(
    () => ({
      session,
      devices,
      device,
      selectDevice,
      latest: scopedLatest,
      liveLatest: scopedLiveLatest,
      history: scopedHistory,
      openAlerts: scopedAlerts,
      alertsAvailable,
      range: activeRange,
      snapshotAnchor: anchor,
      setRange,
      paused,
      setPaused,
      refreshSeconds,
      setRefreshSeconds,
      zone,
      zoneSelection,
      routerZone,
      setZone,
      theme,
      setTheme: setThemeState,
      tick,
      refreshAt,
      refresh,
      refreshAlerts,
      manualRefresh,
      lastRefreshAt,
      error: deviceError || metricError,
      transport: beta?'Frozen preview · manual refresh':paused ? 'Paused' : transport,
      loading,
    }),
    [
      session,
      devices,
      device,
      selectDevice,
      scopedLatest,
      scopedLiveLatest,
      scopedHistory,
      scopedAlerts,
      alertsAvailable,
      activeRange,
      anchor,
      beta,
      paused,
      refreshSeconds,
      setRefreshSeconds,
      zone,
      zoneSelection,
      routerZone,
      setZone,
      theme,
      tick,
      refreshAt,
      refresh,
      refreshAlerts,
      manualRefresh,
      lastRefreshAt,
      deviceError,
      metricError,
      transport,
      loading,
    ],
  );

  return (
    <QueryContext.Provider value={registry}>
      <Context.Provider value={value}>{children}</Context.Provider>
    </QueryContext.Provider>
  );
}

function sameDeps(a: unknown[], b: unknown[]): boolean {
  return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

export function useQuery<T>(
  query: (signal:AbortSignal) => PromiseLike<{ data: T | null; error: { message: string } | null }>,
  scopeDeps: unknown[],
  refreshDeps: unknown[] = [],
) {
  const [result, setResult] = useState<{ data: T | null; scope: unknown[] } | null>(null);
  const [errorState, setErrorState] = useState<{ message: string; scope: unknown[]; background: boolean } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [retryVersion,setRetryVersion]=useState(0);
  const retry=useCallback(()=>{setErrorState(null);setRetryVersion(n=>n+1);},[]);
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);
  const registry = useContext(QueryContext);
  const id = useId();
  const isCurrent = result !== null && sameDeps(scopeDeps, result.scope);
  const matchingError = errorState && sameDeps(scopeDeps, errorState.scope) ? errorState : null;
  const blockingError = matchingError && !matchingError.background ? matchingError.message : '';
  const refreshError = matchingError && matchingError.background ? matchingError.message : '';
  const scopeAtEffectRef = useRef(isCurrent);
  useEffect(() => { scopeAtEffectRef.current = isCurrent; });
  const allDeps = [...scopeDeps, ...refreshDeps, registry?.epoch,retryVersion];

  useEffect(() => {
    let active = true;
    const background = scopeAtEffectRef.current;
    if (background) {
      setRefreshing(true);
    } else {
      setRefreshing(false);
    }
    const scopeSnapshot = [...scopeDeps];
    const controller=new AbortController();
    const work = withTimeout(Promise.resolve().then(()=>query(controller.signal)))
      .then((response) => {
        if (response.error) throw new Error(response.error.message);
        if (active) {
          setResult((prev) =>
            prev && sameDeps(prev.scope, scopeSnapshot) && sameSnapshot(prev.data, response.data)
              ? prev
              : { data: response.data, scope: scopeSnapshot },
          );
          setErrorState(null);
          setRefreshedAt(new Date().toISOString());
        }
      })
      .catch((err) => {
        if (active) setErrorState({ message: actionError(err), scope: scopeSnapshot, background });
        throw err;
      })
      .finally(() => {
        controller.abort();
        if (active) setRefreshing(false);
      });
    registry?.track(id, work);
    void work.catch(() => {});
    return () => {
      active = false;
      controller.abort();
    };
  }, allDeps);

  return {
    data: isCurrent ? (result?.data ?? null) : null,
    error: blockingError,
    refreshError,
    loading: !isCurrent && !blockingError,
    refreshing,
    refreshedAt: isCurrent ? refreshedAt : null,
    retry,
    isCurrent,
  };
}
