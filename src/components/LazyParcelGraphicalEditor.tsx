import { lazy } from 'react';

/** Dedicated lazy boundary so graphical editing does not increase the initial application chunk. */
const LazyParcelGraphicalEditor = lazy(() => import('./ParcelGraphicalEditor'));

export default LazyParcelGraphicalEditor;
