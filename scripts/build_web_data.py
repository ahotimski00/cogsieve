"""Build the data behind the web demo: large San Diego County parcels scored on every screen.

Three cached scoring steps, then an export:

    python scripts/build_web_data.py score lcmap
    python scripts/build_web_data.py score fire
    python scripts/build_web_data.py score slope   # needs scripts/build_slope_cog.py output
    python scripts/build_web_data.py export

Inputs:
    python scripts/fetch_san_diego_parcels.py --where "Shape__Area>=56600 AND TAXSTAT='T'" \\
        --out data/sd_parcels_10ac_taxable.parquet
    python scripts/build_slope_cog.py --bbox -117.62 32.52 -116.06 33.52 \\
        --out data/san_diego_county_slope_classes.tif

Every parcel is scored on every screen, unlike `run_screens`, which skips parcels that already
failed. The browser moves the thresholds, so it needs all the scores.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import sys
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import typer

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from cogsieve import CoverageScreen, class_coverage, mtbs_asset_url  # noqa: E402
from demos.solar_siting.screens import build_solar_screens  # noqa: E402

PARCELS = ROOT / "data/sd_parcels_10ac_taxable.parquet"
SLOPE = ROOT / "data/san_diego_county_slope_classes.tif"
SCORES = ROOT / "data/web_scores"
OUT = ROOT / "web/public/data"
EXPECTED = ROOT / "web/test/expected.json"

BBOX = (-117.60, 32.53, -116.08, 33.51)
ACRE_M2 = 4046.8564224
MIN_ACRES = 10
LEASE_BOOK = 760
LCMAP_YEAR = 2021
SIMPLIFY_M = 8
GROUPS = {
    "lcmap": ["grass_shrub", "barren", "developed", "cropland", "tree_cover", "water", "wetlands"],
    "slope": ["0_to_2pct", "2_to_5pct", "5_to_10pct", "10_to_20pct", "over_20pct"],
    "fire": ["high", "moderate", "low", "unburned_low", "increased_greenness", "mask", "outside"],
}

COUNTY_URL = (
    "https://tigerweb.geo.census.gov/arcgis/rest/services/Generalized_ACS2023/State_County/MapServer/11/query"
)

# SanGIS jurisdiction codes. CN, the unincorporated county, is handled in place_names().
CITIES = {
    "CB": "Carlsbad", "CO": "Coronado", "CV": "Chula Vista", "DM": "Del Mar", "EC": "El Cajon",
    "EN": "Encinitas", "ES": "Escondido", "IB": "Imperial Beach", "LG": "Lemon Grove", "LM": "La Mesa",
    "NC": "National City", "OC": "Oceanside", "PW": "Poway", "SD": "San Diego", "SM": "San Marcos",
    "SO": "Solana Beach", "ST": "Santee", "VS": "Vista",
}  # fmt: skip

app = typer.Typer(add_completion=False)


def load_parcels() -> gpd.GeoDataFrame:
    """Read parcels, fix geometry, merge records that share a shape, keep MIN_ACRES and up."""
    raw = gpd.read_parquet(PARCELS)[["APN", "SITUS_JURI", "SITUS_COMM", "geometry"]].sort_values("APN")
    # Parcel numbers from 760 up are leases and similar interests, many of them drawn over
    # government land whose own parcel is tax-exempt (Camp Pendleton, for one). Drop them.
    fetched = len(raw)
    raw = raw[raw["APN"].str[:3].astype(int) < LEASE_BOOK].copy()
    bad = ~raw.is_valid
    raw["geometry"] = raw.geometry.make_valid()
    shape_id = raw.geometry.normalize().to_wkb()
    raw["records"] = raw.groupby(shape_id)["APN"].transform("size")
    parcels = raw[~shape_id.duplicated()].copy()
    parcels["acres"] = parcels.to_crs(5070).area / ACRE_M2
    distinct = len(parcels)
    parcels = parcels[parcels["acres"] >= MIN_ACRES].reset_index(drop=True)
    print(
        f"{fetched:,} records, {fetched - len(raw):,} leases dropped, {int(bad.sum())} shapes fixed, "
        f"{distinct:,} distinct shapes, "
        f"{len(parcels):,} at {MIN_ACRES}+ acres (EPSG:5070)"
    )
    return parcels


def lcmap_urls() -> list[str]:
    """Every LCMAP tile over the county. `lcmap_asset_url` returns only the first."""
    import planetary_computer
    import pystac_client

    catalog = pystac_client.Client.open(
        "https://planetarycomputer.microsoft.com/api/stac/v1", modifier=planetary_computer.sign_inplace
    )
    items = catalog.search(collections=["usgs-lcmap-conus-v13"], bbox=BBOX).items()
    return [
        i.assets["lcpri"].href
        for i in items
        if i.properties.get("start_datetime", "").startswith(str(LCMAP_YEAR))
    ]


def local_mosaic(urls: list[str], name: str, zero_is_data: bool = False) -> Path:
    """Clip remote rasters to the county and save one local GeoTIFF, so parcels can cross tiles.

    MTBS stores "outside every fire" as 0 and marks it nodata, which exactextract leaves out of
    the parcel's area. zero_is_data keeps those pixels, so shares are of the whole parcel.
    """
    import rasterio
    from rasterio.merge import merge
    from rasterio.warp import transform_bounds

    path = ROOT / f"data/{name}.tif"
    if path.exists():
        return path
    sources = [rasterio.open(u) for u in urls]
    crs = sources[0].crs
    arr, transform = merge(sources, bounds=transform_bounds(4326, crs, *BBOX, densify_pts=51))
    nodata = None if zero_is_data else sources[0].nodata
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        dtype=arr.dtype,
        count=1,
        height=arr.shape[1],
        width=arr.shape[2],
        crs=crs,
        transform=transform,
        nodata=nodata,
        compress="DEFLATE",
        tiled=True,
    ) as dst:
        dst.write(arr)
    print(
        f"{path.name}: {len(urls)} tile(s), shape {arr.shape[1:]}, nodata {nodata}, "
        f"CRS {crs.to_string()[:40]}"
    )
    return path


def screen_for(group: str) -> CoverageScreen:
    """The CoverageScreen for one group of scores."""
    if group == "slope":
        classes = dict(enumerate(GROUPS["slope"], start=1))
        return CoverageScreen(
            "slope", SLOPE, {k: classes[k] for k in (1, 2)}, {k: classes[k] for k in (3, 4, 5)}
        )
    if group == "lcmap":
        import cogsieve
        import demos.solar_siting.screens as solar

        # Reuse the demo's class lists; only the raster changes to the full mosaic.
        solar.lcmap_asset_url = lambda year, bbox: ""  # type: ignore[assignment]
        base = build_solar_screens(LCMAP_YEAR, BBOX)[0]
        solar.lcmap_asset_url = cogsieve.lcmap_asset_url
        return CoverageScreen(
            "lcmap", local_mosaic(lcmap_urls(), "sd_lcmap_2021"), base.pass_classes, base.track_classes
        )
    path = local_mosaic([mtbs_asset_url(2007, BBOX)], "sd_mtbs_2007_full", zero_is_data=True)
    return CoverageScreen(
        "fire",
        path,
        {3: "moderate", 4: "high"},
        {0: "outside", 1: "unburned_low", 2: "low", 5: "increased_greenness", 6: "mask"},
    )


@app.command()
def score(group: str) -> None:
    """Score every parcel on one raster and cache the result."""
    parcels = load_parcels()
    scored = class_coverage(parcels, screen_for(group))
    cols = [f"{group}_{c}_frac" for c in GROUPS[group]] + [f"{group}_pass_frac"]
    SCORES.mkdir(parents=True, exist_ok=True)
    scored[["APN", *cols]].to_parquet(SCORES / f"{group}.parquet")
    total = scored[cols[:-1]].sum(axis=1)
    print(
        f"{group}: class shares sum min {total.min():.2f} median {total.median():.2f}; "
        f"none at all {(total < 0.01).sum():,}"
    )
    print(scored[f"{group}_pass_frac"].describe().round(3).to_dict())


def county_outline() -> dict:
    """San Diego County from the Census 1:500,000 boundaries, which follow the coast."""
    import requests

    params = {
        "where": "GEOID='06073'",
        "outFields": "GEOID",
        "f": "geojson",
        "outSR": "4326",
        "geometryPrecision": "4",
    }
    response = requests.get(COUNTY_URL, params=params, timeout=60)
    response.raise_for_status()
    outline = response.json()
    if len(outline["features"]) != 1:
        raise SystemExit(f"expected one county, got {len(outline['features'])}")
    return outline


def place_names(parcels: pd.DataFrame) -> pd.Series:
    """City for parcels inside one, otherwise the community in the county's address records.

    A parcel outside city limits can still have a city's name in its address, so those say "Near".
    """
    community = parcels["SITUS_COMM"].fillna("").str.strip().str.title()
    outside = community.where(~community.isin(CITIES.values()), "Near " + community)
    outside = outside.replace("", "San Diego County")
    return parcels["SITUS_JURI"].map(CITIES).fillna(outside)


def permille(share: pd.Series) -> list[int]:
    """Shares as whole tenths of a percent, rounded down so `>=` gives the same answer as in Python."""
    return np.floor(share.to_numpy() * 1000 + 1e-9).astype(int).tolist()


def _case(min_acres: int, cutoffs: dict[str, int], steps: list[pd.DataFrame]) -> dict:
    """One set of cutoffs with the count after each step and a hash of the surviving parcels."""
    apns = "\n".join(sorted(steps[-1]["APN"]))
    return {
        "minAcres": min_acres,
        "cutoffs": cutoffs,
        "counts": [len(s) for s in steps],
        "apnSha1": hashlib.sha1(apns.encode()).hexdigest(),
    }


def write_expected(parcels: gpd.GeoDataFrame) -> None:
    """Save the answers from the full-precision scores, for the browser filter's test."""
    cases = []
    for min_acres in (10, 20, 40):
        big = parcels[parcels["acres"] >= min_acres]
        for land, flat in ((80, 90), (60, 80), (40, 60), (73, 37), (100, 100), (0, 0)):
            step = big[big["lcmap_pass_frac"] >= land / 100]
            final = step[step["slope_pass_frac"] >= flat / 100]
            cases.append(_case(min_acres, {"lcmap": land, "slope": flat}, [big, step, final]))
        for burn in (50, 10, 1, 33, 100):
            cases.append(_case(min_acres, {"fire": burn}, [big, big[big["fire_pass_frac"] >= burn / 100]]))
    EXPECTED.parent.mkdir(parents=True, exist_ok=True)
    EXPECTED.write_text(json.dumps(cases, indent=1) + "\n")
    print(f"{EXPECTED.relative_to(ROOT)}: {len(cases)} cases")


@app.command()
def export() -> None:
    """Join the scores and write the files the web page loads."""
    parcels = load_parcels()
    for group in GROUPS:
        parcels = parcels.merge(pd.read_parquet(SCORES / f"{group}.parquet"), on="APN", validate="1:1")
    for group in GROUPS:
        unscored = parcels[[f"{group}_{c}_frac" for c in GROUPS[group]]].sum(axis=1) < 0.01
        if unscored.any():
            raise SystemExit(
                f"{int(unscored.sum())} parcels have no {group} pixels: "
                f"{parcels[unscored].APN.head().tolist()}"
            )

    shapes = parcels.to_crs(32611).simplify(SIMPLIFY_M).to_crs(4326).set_precision(0.00001)
    features = [
        {"type": "Feature", "id": i, "properties": {}, "geometry": g.__geo_interface__}
        for i, g in enumerate(shapes)
    ]
    table = {
        "apn": parcels["APN"].tolist(),
        "place": place_names(parcels).tolist(),
        "acres": np.floor(parcels["acres"] * 100).astype(int).tolist(),
        **{
            f"{group}_{c}": permille(parcels[f"{group}_{c}_frac"])
            for group, classes in GROUPS.items()
            for c in [*classes, "pass"]
        },
    }
    write_expected(parcels)
    OUT.mkdir(parents=True, exist_ok=True)
    files = {
        "parcels.json": {"type": "FeatureCollection", "features": features},
        "scores.json": table,
        "county.json": county_outline(),
    }
    for name, obj in files.items():
        raw = json.dumps(obj, separators=(",", ":")).encode()
        (OUT / name).write_bytes(raw)
        print(f"{name}: {len(raw) / 1e6:.1f} MB, {len(gzip.compress(raw, 6)) / 1e6:.2f} MB gzipped")


if __name__ == "__main__":
    app()
