// Test-only loopback origin. Omitting these two headers in this process
// must leave the production server and all application code unchanged.
import {headers} from '../../scripts/local-files.mjs'
delete headers['Cross-Origin-Opener-Policy']
delete headers['Cross-Origin-Embedder-Policy']
process.env.PORT='4191'
await import('../../scripts/serve.mjs')
