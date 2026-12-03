# Sourced by run.sh. Objects live only in this run's private output directory.
wait_for_host_objects() {
  local pid failed=0
  for pid in "$@"; do
    wait "$pid" || failed=1
  done
  return "$failed"
}

host_cc() {
  local -a compile_flags=() link_args=() jobs=()
  local -A queued=()
  local flag_hash cache_dir arg object
  local parallel=${NICX_HOST_COMPILE_JOBS:-2}
  local started=$SECONDS
  if [[ ! $parallel =~ ^[1-8]$ ]]; then
    echo 'NICX_HOST_COMPILE_JOBS must be an integer from 1 to 8.' >&2
    return 2
  fi
  while [[ $1 != -- ]]; do
    compile_flags+=("$1")
    shift
  done
  shift

  # Macros, include paths and sanitizer settings can differ between binaries.
  flag_hash=$(printf '%s\0' "${compile_flags[@]}" | sha256sum)
  cache_dir="$out/host-objects/${flag_hash%% *}"
  for arg in "$@"; do
    if [[ $arg == "$repo/"*.c ]]; then
      object="$cache_dir/${arg#"$repo/"}.o"
      if [[ ! -f $object && ! ${queued[$object]+present} ]]; then
        mkdir -p -- "${object%/*}"
        "$cc" "${compile_flags[@]}" -c "$arg" -o "$object" &
        jobs+=("$!")
        queued[$object]=1
        if (( ${#jobs[@]} == parallel )); then
          wait_for_host_objects "${jobs[@]}" || return 1
          jobs=()
        fi
      fi
      link_args+=("$object")
    else
      link_args+=("$arg")
    fi
  done
  wait_for_host_objects "${jobs[@]}" || return 1
  "$cc" "${compile_flags[@]}" "${link_args[@]}" || return $?
  if [[ ${NICX_HOST_COMPILE_TIMINGS:-0} == 1 ]]; then
    local i
    for (( i=0; i<${#link_args[@]}-1; i++ )); do
      if [[ ${link_args[i]} == -o ]]; then
        printf 'HOST_COMPILE %s %ss (parallel=%s)\n' "${link_args[i+1]##*/}" "$((SECONDS-started))" "$parallel"
        break
      fi
    done
  fi
}
