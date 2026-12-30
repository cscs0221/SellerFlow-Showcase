import regionsUrl from '../../assets/buyer-location-regions.json?url';

type Position = readonly [longitude: number, latitude: number];
type Polygon = readonly (readonly Position[])[];
type Region = readonly [country: string, polygons: readonly Polygon[]];

function insideRing([x, y]: Position, ring: readonly Position[]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[j];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) {
      inside = !inside;
    }
  }
  return inside;
}

export async function findBuyerCountry(
  { longitude, latitude }: Pick<GeolocationCoordinates, 'longitude' | 'latitude'>,
  signal: AbortSignal,
) {
  const response = await fetch(regionsUrl, { signal });
  if (!response.ok) return undefined;
  const regions: Region[] = await response.json();
  const point: Position = [longitude, latitude];
  return regions.find(([, polygons]) => polygons.some(([outer, ...holes]) =>
    insideRing(point, outer) && !holes.some(hole => insideRing(point, hole)),
  ))?.[0];
}
