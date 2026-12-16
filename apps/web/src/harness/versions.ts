/**
 * Version stamps recorded in every capture state, so a screenshot can be tied
 * to the code that drew it. `app`/`core` follow package.json (0.0.1); the
 * importer version comes from the shared parser so it cannot drift.
 */
import { IMPORTER_VERSION } from '../../../../packages/core/src/import/import-dataset.ts';

export interface Versions {
  app: string;
  core: string;
  importer: string;
  three?: string;
  helix?: string;
}

export const VERSIONS: Versions = {
  app: '0.0.1',
  core: '0.1.0',
  importer: IMPORTER_VERSION,
  three: '0.180.0',
  helix: 'task06-subtle-pairing-v4',
};
