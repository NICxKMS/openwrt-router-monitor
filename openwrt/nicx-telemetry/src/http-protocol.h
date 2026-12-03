#ifndef NICX_HTTP_PROTOCOL_H
#define NICX_HTTP_PROTOCOL_H
#include "credential.h"
#include "spool.h"
#include <stdint.h>
/* Private same-ABI IPC, never a network format. Both sides check size
 * before accepting a message. One request at a time. */
enum nv_route { NV_ROUTE_CHALLENGE=1,NV_ROUTE_REGISTER,NV_ROUTE_TELEMETRY,NV_ROUTE_RECOVER,NV_ROUTE_DIAGNOSTIC_POLL };
enum nv_http_error { NV_HTTP_OK,NV_HTTP_NETWORK,NV_HTTP_LIMIT,NV_HTTP_LOCAL,NV_HTTP_CANCELLED };
struct nv_http_request {
    uint32_t id,route,length,gzip,want_hint,file_body,body_crc;
    struct nv_credential credential;
};
struct nv_http_reply {
    uint32_t id,error,status,length,retry_after,connections,gzip,diagnostic_hint;
};
enum nv_diagnostic_hint {NV_HINT_UNKNOWN,NV_HINT_EMPTY,NV_HINT_PENDING};
#define NV_HTTP_INLINE_BYTES 4096u
#define NV_HTTP_TIMEOUT_MS 22000
#define NV_HTTP_RETRY_MAX 900
const char *nv_route_path(unsigned route);
bool nv_http_request_valid(const struct nv_http_request *r);
bool nv_http_reply_valid(const struct nv_http_reply *r,uint32_t id);
#endif
