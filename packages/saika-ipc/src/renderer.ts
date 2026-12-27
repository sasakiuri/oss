// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

// Import first in renderer entry points. Even Zod's caught eval probe triggers a CSP violation.
z.config({ jitless: true });
