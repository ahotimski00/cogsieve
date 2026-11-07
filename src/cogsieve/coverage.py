"""Fractional class coverage via exactextract.

Reads windowed raster data only over each polygon's bounding box. For COGs served
over HTTP this means range requests, not whole-file downloads, so a screen runs
without pulling the full scene. See scripts/bench_rasterstats.py for a measured
comparison against the standard zonal-stats path.
"""

from __future__ import annotations

import geopandas as gpd
import rasterio
from exactextract import exact_extract

from cogsieve.screen import CoverageScreen


def class_coverage(
    polygons: gpd.GeoDataFrame,
    screen: CoverageScreen,
) -> gpd.GeoDataFrame:
    """Compute per-class fractional coverage for each polygon.

    Returns a copy of `polygons` with one column per class in screen.all_classes
    (named via screen.column_for), the aggregate `pass_column`, and a boolean
    `keep_column` reflecting the threshold (respecting `invert`).

    Fractions are normalized over each polygon's valid (non-nodata) cells; nodata
    is excluded from the denominator, so the per-class fractions of any polygon
    that touches at least one valid cell sum to ~1.0.
    """
    raster_path = str(screen.raster)
    with rasterio.open(raster_path) as src:
        raster_crs = src.crs

    working = polygons.to_crs(raster_crs) if polygons.crs != raster_crs else polygons.copy()

    classes = sorted(screen.all_classes.keys())
    # exactextract returns one row per polygon with two list-valued columns:
    #   unique = [class_values_observed], frac = [fraction_each]
    # We pivot those into one column per requested class, defaulting to 0.0.
    results = exact_extract(
        rast=raster_path,
        vec=working,
        ops=["unique", "frac"],
        output="pandas",
        include_geom=False,
    )

    out = polygons.copy()
    for cls in classes:
        out[screen.column_for(cls)] = 0.0

    for row_idx, (uniq, fracs) in enumerate(zip(results["unique"], results["frac"], strict=True)):
        if uniq is None:
            continue
        for u, f in zip(uniq, fracs, strict=True):
            cls = int(u)
            if cls in screen.all_classes:
                out.iat[row_idx, out.columns.get_loc(screen.column_for(cls))] = float(f)

    pass_frac = sum(out[screen.column_for(c)] for c in screen.pass_classes)
    out[screen.pass_column] = pass_frac

    if screen.invert:
        out[screen.keep_column] = pass_frac < screen.min_coverage
    else:
        out[screen.keep_column] = pass_frac >= screen.min_coverage

    return out


def cache_key(screen: CoverageScreen, polygon_hash: str) -> str:
    """Deterministic cache key for a screen against a specific polygon set.

    Includes every parameter that changes the stored `keep_column`: the pass and
    track class sets (kept separate, since only pass classes count toward the
    threshold), the threshold, and `invert`. Omitting `invert` here would let a
    re-run with a flipped polarity replay a stale keep column.
    """
    pass_cls = "-".join(str(c) for c in sorted(screen.pass_classes))
    track_cls = "-".join(str(c) for c in sorted(screen.track_classes))
    polarity = "inv" if screen.invert else "std"
    return (
        f"{screen.name}__{polygon_hash}__pass{pass_cls}__track{track_cls}"
        f"__thr{screen.min_coverage}__{polarity}"
    )


def polygon_hash(polygons: gpd.GeoDataFrame) -> str:
    """Stable short hash of polygon geometries + count, for cache invalidation.

    Hashes the actual geometry bytes (WKB), not just the overall bounding box,
    so two different polygon sets that happen to share a count and extent do not
    collide on the same cache key.
    """
    import hashlib

    h = hashlib.sha1()
    h.update(str(len(polygons)).encode())
    for wkb in polygons.geometry.to_wkb():
        h.update(wkb)
    return h.hexdigest()[:12]
