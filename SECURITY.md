# Security

## Security model

- **Separated control-plane tokens.** The Admin Token manages projects, versions, domains and the passcode gate. The Release Token can only reserve, upload and finalize builds. The two tokens must differ, and neither is accepted as a site passcode.
- **Presigned uploads.** The CLI and GitHub Actions ask the server for short-lived upload URLs. Storage credentials (OSS, COS, R2, S3) stay on the server and are never needed on developer machines or CI runners.
- **Passcode gate.** Protected sites return HTTP 401 with a passcode page. A correct passcode sets a signed, HttpOnly cookie scoped to the root domain. Gate responses do not include internal project names, storage paths or commit hashes. Verification attempts are rate limited.
- **One-time setup token.** Before initialization, the server prints a one-time Setup Token. It is required to complete setup and stops working afterwards.
- **Single data volume.** Configuration, the SQLite database and local site files live under `/data`. Keep this volume private and back it up.

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's private vulnerability reporting on this repository instead, and include steps to reproduce.
