# GIS Software

**Application** · Source under review

Explore land and terrain data in a local geographic mapping workspace.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`tests/fixtures/geotiff/geographic-real.tif`](tests/fixtures/geotiff/geographic-real.tif).

Open a disposable copy and compare coordinate bounds before editing. Vector GeoJSON import and automatic reprojection for degree-grid parcel editing are unavailable.

## Scope and data

Start with a supported terrain raster. Vector GeoJSON import and automatic reprojection for parcel editing are unavailable in this edition.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a compatible later 24.x release and npm. See [package scripts](package.json) for the available checks. Start in a clean checkout at the repository root.

```sh
npm ci --ignore-scripts
npm run build
```

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[Source-available evaluation](LICENSE) applies to the original project material. Third-party components retain their own terms.
