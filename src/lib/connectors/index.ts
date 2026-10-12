import type { RegionId } from "@/lib/model/types";
import { amba } from "./amba";
import { cordoba } from "./cordoba";
import { laplata } from "./laplata";
import type { RegionConnector } from "./types";

export const CONNECTORS: Record<RegionId, RegionConnector> = { amba, laplata, cordoba };

export const REGION_IDS = Object.keys(CONNECTORS) as RegionId[];
