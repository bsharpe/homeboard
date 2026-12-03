import { describe, expect, it } from 'vitest';
import {
  buildRadarTileGrid,
  latLonToTileFloat,
  MAP_ZOOM,
  RADAR_ZOOM,
} from './ForecastRadarSlide';

describe('buildRadarTileGrid', () => {
  it('zooms map tiles closer than RainViewer max zoom while keeping radar tiles aligned', () => {
    expect(MAP_ZOOM).toBeGreaterThan(RADAR_ZOOM);
    expect(RADAR_ZOOM).toBeLessThanOrEqual(7);

    const grid = buildRadarTileGrid(39.7392, -104.9903); // Denver, CO
    expect(grid.mapTiles.length).toBe(35); // 7x5 grid
    expect(grid.radarTiles.length).toBeGreaterThanOrEqual(4);
    expect(grid.radarTiles.length).toBeLessThanOrEqual(9);

    // Radar tiles must completely cover the map canvas [0, canvasWidth] x [0, canvasHeight]
    const minLeft = Math.min(...grid.radarTiles.map((t) => t.left));
    const maxRight = Math.max(...grid.radarTiles.map((t) => t.left + t.size));
    const minTop = Math.min(...grid.radarTiles.map((t) => t.top));
    const maxBottom = Math.max(...grid.radarTiles.map((t) => t.top + t.size));

    expect(minLeft).toBeLessThanOrEqual(0);
    expect(maxRight).toBeGreaterThanOrEqual(grid.canvasWidth);
    expect(minTop).toBeLessThanOrEqual(0);
    expect(maxBottom).toBeGreaterThanOrEqual(grid.canvasHeight);

    // Verify exact Mercator alignment: home coordinate in radar-tile space equals pin position on canvas
    const radarHome = latLonToTileFloat(39.7392, -104.9903, RADAR_ZOOM);
    const homeRadarTile = grid.radarTiles.find(
      (t) => t.tx === Math.floor(radarHome.x) && t.ty === Math.floor(radarHome.y),
    );
    expect(homeRadarTile).toBeDefined();

    const pinPxX = grid.canvasWidth / 2 - grid.offsetX;
    const pinPxY = grid.canvasHeight / 2 - grid.offsetY;
    const radarPinPxX = homeRadarTile!.left + (radarHome.x - Math.floor(radarHome.x)) * homeRadarTile!.size;
    const radarPinPxY = homeRadarTile!.top + (radarHome.y - Math.floor(radarHome.y)) * homeRadarTile!.size;

    expect(radarPinPxX).toBeCloseTo(pinPxX, 5);
    expect(radarPinPxY).toBeCloseTo(pinPxY, 5);
  });

  it('wraps horizontal tile indices cleanly near the antimeridian', () => {
    const grid = buildRadarTileGrid(0, 179.9);
    const mapMax = 2 ** MAP_ZOOM;
    const radarMax = 2 ** RADAR_ZOOM;

    for (const tile of grid.mapTiles) {
      expect(tile.tx).toBeGreaterThanOrEqual(0);
      expect(tile.tx).toBeLessThan(mapMax);
    }
    for (const tile of grid.radarTiles) {
      expect(tile.tx).toBeGreaterThanOrEqual(0);
      expect(tile.tx).toBeLessThan(radarMax);
    }
  });
});
