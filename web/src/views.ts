// Everything that differs between the two tabs.

export interface Screen {
  group: string;
  /** Funnel label, e.g. "Mostly open land". */
  step: string;
  /** Slider name, used in "Open land: at least 60% of the parcel". */
  name: string;
  hint: string;
  min: number;
  /** "is flat", used in the parcel card: "41% is flat, the cutoff is 80%". */
  verb: string;
  classes: [column: string, label: string][];
  cardTitle: string;
}

export interface View {
  id: string;
  tab: string;
  title: string;
  intro: string;
  screens: Screen[];
  /** Strict, default, broad. One number per screen. */
  presets: { label: string; percents: number[] }[];
  result: string;
  legend: { passed: string; near: string; failed: string };
}

export const VIEWS: View[] = [
  {
    id: "solar",
    tab: "Solar",
    title: "Find big, flat, open parcels",
    intro:
      "Each parcel in San Diego County is scored by how much of it is open land and how much is nearly flat. Move a cutoff and watch parcels drop out.",
    screens: [
      {
        group: "lcmap",
        step: "Mostly open land",
        name: "Open land",
        hint: "Grass, shrub or bare ground in 2021",
        min: 0,
        verb: "is open land",
        cardTitle: "Land cover",
        classes: [
          ["grass_shrub", "Grass or shrub"],
          ["barren", "Bare ground"],
          ["developed", "Developed"],
          ["cropland", "Cropland"],
          ["tree_cover", "Trees"],
          ["water", "Water"],
          ["wetlands", "Wetlands"],
        ],
      },
      {
        group: "slope",
        step: "Also nearly flat",
        name: "Flat ground",
        hint: "Slope of 5% or less",
        min: 0,
        verb: "is nearly flat",
        cardTitle: "Slope",
        classes: [
          ["0_to_2pct", "0 to 2%"],
          ["2_to_5pct", "2 to 5%"],
          ["5_to_10pct", "5 to 10%"],
          ["10_to_20pct", "10 to 20%"],
          ["over_20pct", "Over 20%"],
        ],
      },
    ],
    presets: [
      { label: "Strict", percents: [80, 90] },
      { label: "Default", percents: [60, 80] },
      { label: "Broad", percents: [40, 60] },
    ],
    result: "worth a closer look for solar",
    legend: { passed: "Passes both", near: "Open, but too steep", failed: "Not open enough" },
  },
  {
    id: "fire",
    tab: "Fire",
    title: "Find parcels that burned in 2007",
    intro:
      "Wildfires in 2007, including the Witch Fire, burned across San Diego County. Each parcel is scored by how much of it burned at moderate or high severity.",
    screens: [
      {
        group: "fire",
        step: "Burned past the cutoff",
        name: "Burned land",
        hint: "Moderate or high burn severity in 2007",
        min: 1,
        verb: "burned at moderate or high severity",
        cardTitle: "Burn severity",
        classes: [
          ["high", "High"],
          ["moderate", "Moderate"],
          ["low", "Low"],
          ["unburned_low", "Unburned to low"],
          ["increased_greenness", "Greener after"],
          ["mask", "No reading"],
          ["outside", "Outside the fires"],
        ],
      },
    ],
    presets: [
      { label: "Strict", percents: [50] },
      { label: "Default", percents: [10] },
      { label: "Broad", percents: [1] },
    ],
    result: "burned past the cutoff",
    legend: { passed: "Burned past the cutoff", near: "Burned, but less", failed: "No moderate or high burn" },
  },
];

export const SIZES = [10, 20, 40];

/** SanGIS jurisdiction codes. */
export const PLACES: Record<string, string> = {
  CB: "Carlsbad", CN: "Unincorporated county", CO: "Coronado", CV: "Chula Vista", DM: "Del Mar",
  EC: "El Cajon", EN: "Encinitas", ES: "Escondido", IB: "Imperial Beach", LG: "Lemon Grove", LM: "La Mesa",
  NC: "National City", OC: "Oceanside", PW: "Poway", SD: "San Diego", SM: "San Marcos", SO: "Solana Beach",
  ST: "Santee", VS: "Vista",
};
