#include "http-protocol.h"
#include "clock.h"
#include <string.h>
const char *nv_route_path(unsigned route){
    switch(route){
        case NV_ROUTE_CHALLENGE:return "registration-challenge";
        case NV_ROUTE_REGISTER:return "register";
        case NV_ROUTE_TELEMETRY:return "telemetry";
        case NV_ROUTE_RECOVER:return "recover-batch";
        case NV_ROUTE_DIAGNOSTIC_POLL:return "diagnostic-poll";
        default:return NULL;
    }
}
bool nv_http_request_valid(const struct nv_http_request *r){
    return r&&r->id&&nv_route_path(r->route)&&r->length&&r->length<=NV_BATCH_BYTES&&r->gzip<=1&&r->want_hint<=1&&(!r->want_hint||r->route==NV_ROUTE_TELEMETRY)&&
        r->file_body<=1&&
        (r->file_body?r->route==NV_ROUTE_TELEMETRY:(!r->body_crc&&r->length<=NV_HTTP_INLINE_BYTES))&&
        (r->route==NV_ROUTE_TELEMETRY||!r->gzip)&&
        memchr(r->credential.origin,0,sizeof r->credential.origin)&&
        memchr(r->credential.device,0,sizeof r->credential.device)&&
        memchr(r->credential.token,0,sizeof r->credential.token)&&
        nv_origin_valid(r->credential.origin)&&nv_uuid(r->credential.device)&&nv_token_valid(r->credential.token);
}
bool nv_http_reply_valid(const struct nv_http_reply *r,uint32_t id){
    return r&&id&&r->id==id&&r->error<=NV_HTTP_CANCELLED&&r->gzip<=1&&r->diagnostic_hint<=NV_HINT_PENDING&&
        r->length<=NV_RECEIPT_BYTES&&r->retry_after<=NV_HTTP_RETRY_MAX&&
        (r->error==NV_HTTP_OK?(r->status>=100&&r->status<=599):(!r->length&&!r->status&&!r->retry_after&&!r->diagnostic_hint));
}
