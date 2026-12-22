import jscad from "@jscad/modeling"
import type { Geom3 } from "@jscad/modeling/src/geometries/types"
import {
  nemaMotorModelPropsSchema,
  type NemaMotorModelProps,
} from "@tscircuit/modelprinter"

const { subtract, union } = jscad.booleans
const { circle, cuboid, cylinder, rectangle, roundedRectangle } = jscad.primitives
const { rotateY, rotateZ, translate } = jscad.transforms
const { extrudeLinear } = jscad.extrusions
const metal = "#b6bbc0"
const steel = "#737b83"
const rubber = "#202226"

function paint(solid: Geom3, hex: string) {
  return jscad.colors.colorize(jscad.colors.hexToRgb(hex), solid)
}

function disc(radius: number, bottom: number, top: number, x = 0, y = 0) {
  return cylinder({
    radius, height: top - bottom, center: [x, y, (bottom + top) / 2],
    segments: radius > 5 ? 96 : 32,
  })
}

// The 34HS31-6004S1 STEP has four case fasteners on a 91 mm circle.
// Rotate the STEP 180° about X to put the shaft on +Z and cable on +Y.
// These are separate from the square pattern of 6.5 mm mounting holes.
const quarterTurns = [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2]
const tieX = 38.37431
const tieY = -24.44713

function frontFlange(p: NemaMotorModelProps) {
  const halfPitch = p.mountingHoleSpacing / 2
  const outline = subtract(
    roundedRectangle({ size: [86, 86], roundRadius: 8, segments: 64 }),
    ...quarterTurns.map(angle => rotateZ(angle, circle({
      radius: p.mountingHoleDiameter / 2,
      center: [halfPitch, halfPitch],
    }))),
  )
  const flange = translate([0, 0, -10], extrudeLinear({ height: 10 }, outline))
  const slot = union(
    circle({ radius: 4, center: [tieX, tieY] }),
    rectangle({ size: [6, 8], center: [tieX + 3, tieY] }),
  )
  const pocket = translate([0, 0, -4], extrudeLinear({ height: 5 }, slot))
  const head = subtract(
    disc(3.5, -4, -1),
    cuboid({ size: [4.5, 1.7, 2], center: [0, 0, -1] }),
    cuboid({ size: [1.7, 4.5, 2], center: [0, 0, -1] }),
  )
  return [
    paint(subtract(flange, ...quarterTurns.map(a => rotateZ(a, pocket))), metal),
    ...quarterTurns.map(a => paint(rotateZ(a, translate([tieX, tieY, 0], head)), steel)),
  ]
}

// A 5 x 5 x 25 mm parallel key sits 3 mm into the shaft. Cut the seat
// through the tip and use a separate solid so CAD exports retain the key.
function keyedShaft(shaft: Geom3, tip: number) {
  const end = (z: number, depth: number) =>
    translate([4 + depth / 2, 0, z], rotateY(Math.PI / 2, disc(2.5, -depth / 2, depth / 2)))
  const base = tip - 22.5
  const seat = union(
    end(base, 6),
    cuboid({ size: [6, 5, 24], center: [7, 0, base + 12] }),
  )
  const key = union(
    end(base, 5),
    cuboid({ size: [5, 5, 20], center: [6.5, 0, base + 10] }),
    end(tip - 2.5, 5),
  )
  return [paint(subtract(shaft, seat), "#c5c9ce"), paint(key, steel)]
}

function cable(p: NemaMotorModelProps) {
  const z = -p.bodyLength + p.rearCapLength
  const jacketLength = p.wireLength * 0.7
  const rotate = (part: Geom3) => rotateZ((p.wireSideAngle - 90) * Math.PI / 180, part)
  // Show a short length of jacket and the four conductor ends in place
  // of the full metre of flexible cable.
  return [
    paint(cuboid({ size: [26.5, 5, 16.5], center: [0, 45.5, z - 8.25] }), rubber),
    paint(cuboid({ size: [17, 7, 11], center: [0, 51.5, z - 5.5] }), rubber),
    paint(disc(3.75, z, z + jacketLength, 0, 49), rubber),
    ...["#252830", "#31924c", "#cf3932", "#266bba"].map((color, index) =>
      paint(disc(1, z + jacketLength, z + p.wireLength,
        index % 2 ? 1.25 : -1.25, index < 2 ? 47.75 : 50.25), color)),
  ].map(rotate)
}

/**
 * Detail the library's NEMA34 solids in the motor's local coordinates.
 * Preserve the configurable core, alternate shafts, rear patterns and JST
 * connectors. Only fit stock hardware where its mating dimensions match.
 */
export function renderNema34(
  values: Record<string, unknown>,
  spec: string,
  render: (props: Record<string, unknown>) => Geom3[],
): Geom3[] {
  const p = nemaMotorModelPropsSchema.parse(values)
  const flags = new Set(spec.toLowerCase().split("_"))
  const stockFlange =
    p.bodyWidth === 86 && p.faceCornerChamfer === 8 &&
    p.frontCapLength === 10 && p.mountingHoleThrough &&
    p.mountingHoleSpacing === 69.6 && p.mountingHoleDiameter === 6.5
  const stockRear =
    p.backFacePlain && !flags.has("plainbackface") && !flags.has("backfaceplain") &&
    p.bodyWidth === 86 && p.rearStepped && p.rearCapLength === 17 &&
    p.rearCornerChamfer === 14 * Math.SQRT2 && p.rearCornerFilletRadius === 4 &&
    p.rearCornerRecessRadius === 7
  const stockCable =
    p.wireStubs && p.wireCount === 4 && p.wireDiameter === 2 &&
    p.wireSideAngle % 90 === 0 && p.bodyWidth === 86 && p.rearCapLength === 17 &&
    p.wireLength <= p.bodyLength - p.rearCapLength && p.wireLength >= 5
  const stockShaft =
    p.roundShaft && !flags.has("round") && !flags.has("roundshaft") &&
    p.shaftDiameter === 14 && p.shaftLength >= p.pilotLength + 25
  const parts = render(stockCable ? { ...p, wireStubs: false, noWires: true } : p)
  const result: Geom3[] = []
  // Classify the independent solids by their axial spans, without relying
  // on the order in which jscad-electronics emits them.
  const near = (a: number, b: number) => Math.abs(a - b) < 0.001
  for (const part of parts) {
    const [[x, , lo], [, , hi]] = jscad.measurements.measureBoundingBox(part)
    // The stock flange replaces both the plate and its recessed heads.
    if (stockFlange && lo >= -p.frontCapLength - 0.001 && hi <= 0.001) continue
    if (stockShaft && near(lo, p.pilotLength) && near(hi, p.shaftLength)) {
      result.push(...keyedShaft(part, p.shaftLength))
    } else if (near(lo, 0) && near(hi, p.pilotLength) && p.pilotDiameter === 73 && p.shaftDiameter === 14) {
      // The library starts its shaft at the top of the pilot. Continue
      // that shaft through the annular relief to the mounting face.
      result.push(paint(subtract(part, disc(9, -1, hi + 1)), metal))
      result.push(paint(disc(7, 0, hi), "#c5c9ce"))
    } else if (stockRear && near(lo, -p.bodyLength) && near(x, -43)) {
      const cap = subtract(
        part,
        disc(9, lo - 1, lo + 3),
        ...quarterTurns.map(a => rotateZ(a, disc(2, lo - 1, lo + 3, tieX, tieY))),
      )
      result.push(paint(cap, metal))
    } else if (stockFlange && near(hi, -10) && near(x, -43) && lo < -17) {
      // The silver front casting continues 7 mm past the flange.
      const collar = cuboid({ size: [90, 90, 8], center: [0, 0, -13] })
      result.push(paint(jscad.booleans.intersect(part, collar), metal))
      result.push(paint(subtract(part, collar), "#27292d"))
    } else result.push(part)
  }
  if (stockFlange) result.push(...frontFlange(p))
  if (stockCable) result.push(...cable(p))
  return result
}
