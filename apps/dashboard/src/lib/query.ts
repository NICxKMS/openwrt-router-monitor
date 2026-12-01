import {createContext,useCallback,useContext,useEffect,useId,useRef,useState} from 'react';
import {actionError,withTimeout} from './async';

interface Registry {
  epoch: number;
  track: (id: string, promise: Promise<void>) => void;
}
export const QueryContext=createContext<Registry|null>(null);

export function sameSnapshot(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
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
