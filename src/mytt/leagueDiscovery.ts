/** League discovery: association data, region and league class loading from myTischtennis. */
export { DEFAULT_SEASON, ASSOCIATIONS, normalizeSeason, resolveAssociation } from "./leagueDiscovery/associations.js";
export type { AssociationReference, RegionReference, LeagueClassReference, LeagueHierarchyUpstream } from "./leagueDiscovery/associations.js";
export { extractRegionLinks, toChampionshipSlug, championshipSlugFromUrl, regionsFromHierarchy, loadLeagueRegions } from "./leagueDiscovery/regions.js";
export { loadLeagueClasses } from "./leagueDiscovery/classes.js";
