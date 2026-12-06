import {useCallback,useEffect,useRef,useState} from 'react';
import {actionError,withTimeout} from './async';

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

export function useV2Query<T>(
  query: (signal:AbortSignal) => PromiseLike<{ data: T | null; error: { message: string } | null }>,
  scopeDeps: unknown[],
  refreshDeps: unknown[] = [],
  polling=false,
) {
  const [result, setResult] = useState<{ data: T | null; scope: unknown[] } | null>(null);
  const [errorState, setErrorState] = useState<{ message: string; scope: unknown[]; background: boolean } | null>(null);
  const [readingScope,setReadingScope]=useState<unknown[]|null>(null);
  const [retryVersion,setRetryVersion]=useState(0);
  // A retry is not accepted evidence. Retain the previous scoped error until success.
  const retry=useCallback(()=>setRetryVersion(n=>n+1),[]);
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);
  const isCurrent = result !== null && sameDeps(scopeDeps, result.scope);
  const matchingError = errorState && sameDeps(scopeDeps, errorState.scope) ? errorState : null;
  const blockingError = matchingError && !matchingError.background ? matchingError.message : '';
  const refreshError = matchingError && matchingError.background ? matchingError.message : '';
  const reading=readingScope!==null&&sameDeps(readingScope,scopeDeps);
  const refreshing=reading&&isCurrent;
  const retrying=reading&&matchingError!==null;
  const scopeAtEffectRef = useRef(isCurrent);
  useEffect(() => { scopeAtEffectRef.current = isCurrent; });
  const allDeps = [...scopeDeps, ...refreshDeps,retryVersion];

  useEffect(() => {
    let active = true;
    let controller:AbortController|null=null;
    let interrupted=false;
    let retryTimer:ReturnType<typeof setTimeout>|undefined;
    const background = scopeAtEffectRef.current;
    const scopeSnapshot = [...scopeDeps];
    function cancel(resume:boolean){
      if(retryTimer!==undefined)clearTimeout(retryTimer);
      retryTimer=undefined;
      if(!controller)return;
      const previous=controller;
      controller=null;
      interrupted=resume;
      previous.abort();
      setReadingScope(null);
    }
    function run(){
      if(!active||controller)return;
      if(document.visibilityState!=='visible'){
        interrupted=true;setReadingScope(null);return;
      }
      interrupted=false;
      setReadingScope(scopeSnapshot);
      const request=new AbortController();
      controller=request;
      const current=()=>active&&controller===request&&!request.signal.aborted;
      const work = withTimeout(Promise.resolve().then(()=>{
        request.signal.throwIfAborted();
        return query(request.signal);
      }))
        .then((response) => {
          if (response.error) throw new Error(response.error.message);
          if (current()) {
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
          if (current()) setErrorState({ message: actionError(err), scope: scopeSnapshot, background });
          throw err;
        })
        .finally(() => {
          if(current()){controller=null;setReadingScope(null);}
          request.abort();
        });
      void work.catch(() => {});
    }
    function visibility(){
      if(document.visibilityState!=='visible'){
        cancel(true);
      }else if(interrupted&&retryTimer===undefined){
        // Defer so a simultaneous workspace deadline can replace this
        // effect instead of issuing two reads of the same scope.
        retryTimer=setTimeout(()=>{retryTimer=undefined;run();},0);
      }
    }
    function pause(){
      // A pause stops an ongoing background polling read, not a new
      // navigation/detail read. Explicit refresh while paused is allowed.
      if(polling&&background){cancel(false);interrupted=false;}
    }
    document.addEventListener('visibilitychange',visibility);
    document.addEventListener('nicx-v2-pause-polling',pause);
    run();
    return () => {
      active = false;
      if(retryTimer!==undefined)clearTimeout(retryTimer);
      controller?.abort();
      document.removeEventListener('visibilitychange',visibility);
      document.removeEventListener('nicx-v2-pause-polling',pause);
    };
  }, allDeps);

  return {
    data: isCurrent ? (result?.data ?? null) : null,
    error: blockingError,
    refreshError,
    loading: !isCurrent && !blockingError,
    refreshing,
    retrying,
    refreshedAt: isCurrent ? refreshedAt : null,
    retry,
    isCurrent,
  };
}


export function pauseV2Polling(){
  document.dispatchEvent(new Event('nicx-v2-pause-polling'));
}
