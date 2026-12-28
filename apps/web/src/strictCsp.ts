// Imported first, before any schema is built: zod must not try `new Function`, which the Content
// Security Policy of the build refuses and the browser would report as a violation.
import { z } from 'zod';

z.config({ jitless: true });
