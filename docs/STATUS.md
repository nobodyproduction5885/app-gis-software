# GIS Software · Current scope

Explore land and terrain data in a local geographic mapping workspace.

Start with a supported terrain raster. Vector GeoJSON import and automatic reprojection for parcel editing are unavailable in this edition.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../tests/fixtures/geotiff/geographic-real.tif). Compare the observed result with the expected behavior before relying on it.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Roadmap and limits

The status labels below come from source or project notes. A TODO records an idea without a delivery date or commitment.

- **Unavailable** · Vector GeoJSON import is unsupported here. [Source](../src/domain/import.ts)
- **Unavailable** · No automatic reprojection for editing degree grids. [Source](../src/rendering/parcelEditMapping.ts)

## Test references

- [`tests/components/AnalyticsPanel.test.tsx`](../tests/components/AnalyticsPanel.test.tsx)
- [`tests/components/App.test.tsx`](../tests/components/App.test.tsx)
- [`tests/components/InterpolationPreviewWorkspace.test.tsx`](../tests/components/InterpolationPreviewWorkspace.test.tsx)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.

## Desktop packaging

The lock includes archive-handling tools through the desktop builder and native module build chain. Review those dependencies before creating an installer. Use only trusted inputs in an isolated build directory and verify the artifact contents and provenance before distribution. A renderer or source check does not validate the installer.
