#ifndef NICX_CREDENTIAL_H
#define NICX_CREDENTIAL_H
#include <stdbool.h>
#define NV_ORIGIN_BYTES 254
#define NV_TOKEN_BYTES 69
struct nv_credential {char origin[NV_ORIGIN_BYTES],device[37],token[NV_TOKEN_BYTES];};
/* HTTPS DNS origin only, exact persisted endpoint/device binding. */
bool nv_origin_valid(const char *origin);
bool nv_token_valid(const char *token);
void nv_secret_clear(void *data,unsigned long len);
bool nv_credential_load(int dirfd,const char *file,const char *origin,const char *device,struct nv_credential *out);
#endif
