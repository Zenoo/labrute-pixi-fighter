'use strict';

var symbolData_cjs = require('./symbol-data.cjs');
var pixi_js = require('pixi.js');

/******************************************************************************
Copyright (c) Microsoft Corporation.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
***************************************************************************** */
/* global Reflect, Promise, SuppressedError, Symbol, Iterator */


function __classPrivateFieldGet(receiver, state, kind, f) {
    if (kind === "a" && !f) throw new TypeError("Private accessor was defined without a getter");
    if (typeof state === "function" ? receiver !== state || !f : !state.has(receiver)) throw new TypeError("Cannot read private member from an object whose class did not declare it");
    return kind === "m" ? f : kind === "a" ? f.call(receiver) : f ? f.value : state.get(receiver);
}

function __classPrivateFieldSet(receiver, state, value, kind, f) {
    if (kind === "m") throw new TypeError("Private method is not writable");
    if (kind === "a" && !f) throw new TypeError("Private accessor was defined without a setter");
    if (typeof state === "function" ? receiver !== state || !f : !state.has(receiver)) throw new TypeError("Cannot write private member to an object whose class did not declare it");
    return (kind === "a" ? f.call(receiver, value) : f ? f.value = value : state.set(receiver, value)), value;
}

typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
};

// Shared vertex stage for source SWF effects.
const FLASH_FILTER_VERTEX = `
in vec2 aPosition;
out vec2 vTextureCoord;

uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;

vec4 filterVertexPosition(void)
{
    vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;

    position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
    position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;

    return vec4(position, 0.0, 1.0);
}

vec2 filterTextureCoord(void)
{
    return aPosition * (uOutputFrame.zw * uInputSize.zw);
}

void main(void)
{
    gl_Position = filterVertexPosition();
    vTextureCoord = filterTextureCoord();
}
`;

// Flash's outer glow is a blurred alpha silhouette behind the original image.
// This sampling kernel approximates its blur; the comparison view deliberately
// reports rasterizer differences rather than treating them as exact matches.
const FRAGMENT = `
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform highp vec4 uInputSize;
uniform vec4 glowColor;
uniform vec2 radius;
uniform float strength;
uniform float innerGlow;
uniform float knockout;

void main(void)
{
  vec4 original = texture(uTexture, vTextureCoord);
  float blurred = 0.0;
  float total = 0.0;

  for (int x = -4; x <= 4; x++) {
    for (int y = -4; y <= 4; y++) {
      vec2 samplePoint = vec2(float(x), float(y)) / 4.0;
      float weight = exp(-2.0 * dot(samplePoint, samplePoint));
      float alpha = texture(uTexture,
        vTextureCoord + samplePoint * radius * uInputSize.zw).a;
      blurred += mix(alpha, 1.0 - alpha, innerGlow) * weight;
      total += weight;
    }
  }

  float alpha = clamp(blurred / total * strength, 0.0, 1.0) * glowColor.a;
  alpha *= mix(1.0 - original.a, original.a, innerGlow);
  vec4 glow = vec4(glowColor.rgb * alpha, alpha);
  finalColor = glow + original * (1.0 - knockout) * (1.0 - innerGlow * alpha);
}
`;
function createFlashGlowFilter(source, scale) {
    const color = source.color ?? [255, 255, 255, 255];
    const filter = pixi_js.Filter.from({
        gl: { vertex: FLASH_FILTER_VERTEX, fragment: FRAGMENT, name: 'flash-glow' },
        resources: {
            glowUniforms: {
                glowColor: { value: color.map((channel) => channel / 255), type: 'vec4<f32>' },
                radius: { value: [
                        (source.blurX ?? 0) * scale / 2,
                        (source.blurY ?? 0) * scale / 2,
                    ], type: 'vec2<f32>' },
                strength: { value: source.strength ?? 1, type: 'f32' },
                innerGlow: { value: (source.flags ?? 0) & 128 ? 1 : 0, type: 'f32' },
                knockout: { value: (source.flags ?? 0) & 64 ? 1 : 0, type: 'f32' },
            },
        },
    });
    filter.padding = Math.ceil(Math.max(source.blurX ?? 0, source.blurY ?? 0) * scale);
    return filter;
}

/** Recolor a single pet body texture while retaining its painted shadows. */
function createFurFilter(color, bear) {
    const filter = new pixi_js.ColorMatrixFilter();
    const value = parseInt(color.slice(1), 16);
    const matrix = filter.matrix;
    for (let row = 0; row < 3; row++) {
        const channel = (value >> (16 - row * 8)) & 255;
        // Bear fur is brown (#764701). Map its red-blue difference to the
        // selected channel, preserving neutral black claws and white eye details.
        // The dog's green channel already encodes the shading from white to dark.
        const weight = bear ? (channel - 1) / (118 - 1) : 0;
        matrix[row * 5] = weight;
        matrix[row * 5 + 1] = bear ? 0 : channel / 255;
        matrix[row * 5 + 2] = bear ? 1 - weight : 0;
    }
    filter.matrix = matrix;
    filter.resolution = 'inherit';
    return filter;
}
/** Flash uses additive RGB offsets, including for its named color slots. */
function createPlacementFilters(placement, color, scale = 1) {
    const filters = [];
    const multiply = color ? [1, 1, 1, 1] : placement.colorTransform?.multiply ?? [1, 1, 1, 1];
    const add = [...(placement.colorTransform?.add ?? [0, 0, 0, 0])];
    if (color) {
        const value = parseInt(color.replace('#', ''), 16);
        add[0] = ((value >> 16) & 255) - 255;
        add[1] = ((value >> 8) & 255) - 255;
        add[2] = (value & 255) - 255;
        add[3] = 0;
    }
    const changesColor = multiply.some((value) => value !== 1) || add.some((value) => value !== 0);
    if (changesColor) {
        const filter = new pixi_js.ColorMatrixFilter();
        filter.matrix = [
            multiply[0], 0, 0, 0, add[0] / 255,
            0, multiply[1], 0, 0, add[1] / 255,
            0, 0, multiply[2], 0, add[2] / 255,
            0, 0, 0, multiply[3], add[3] / 255,
        ];
        filters.push(filter);
    }
    for (const source of placement.filters ?? []) {
        if (source.type === 'colorMatrix') {
            const filter = new pixi_js.ColorMatrixFilter();
            filter.matrix = (source.matrix ?? []).map((value, index) => index % 5 === 4 ? value / 255 : value);
            filters.push(filter);
        }
        else if (source.type === 'glow') {
            filters.push(createFlashGlowFilter(source, scale));
        }
        else if (source.type === 'blur' && (source.blurX || source.blurY)) {
            filters.push(new pixi_js.BlurFilter({
                strengthX: (source.blurX ?? 0) * scale / 2,
                strengthY: (source.blurY ?? 0) * scale / 2,
                quality: Math.max(1, (source.flags ?? 8) >> 3),
            }));
        }
    }
    for (const filter of filters)
        filter.resolution = 'inherit';
    return filters;
}

/** Assemble build-encoded spans; only numeric stroke widths depend on fight size. */
function prepareSvg(svg, resolution, minimumPixels) {
    const template = svg.raster;
    if (!template)
        throw new Error(`Missing build-time SVG template for ${svg.name}`);
    const minimumWidth = minimumPixels / resolution;
    let url = 'data:image/svg+xml,';
    for (const part of template.parts) {
        if (typeof part === 'string')
            url += part;
        else if (typeof part === 'number') {
            // Negative widths are the extra, inside-only translucent outlines.
            url += part < 0 ? (minimumWidth > -part ? minimumWidth : 0) : Math.max(part, minimumWidth);
        }
        else
            url += template.source.slice(part[0], part[1]);
    }
    // Pixi keys SVG assets by URL, so different raster densities need distinct URLs.
    return url + `%3C!--${resolution}--%3E`;
}

const definitions = new WeakMap();
const plans = new WeakMap();
const singleSvgs = new WeakMap();
const emptyFrame = [];
const emptyDefinitions = new Map();
// Body placements only. In particular, dog claw effects also have color transforms.
const furParts = new Set([
    'Symbol883', 'Symbol885', 'Symbol887', 'Symbol889', 'Symbol891', 'Symbol893', 'Symbol909',
    'Symbol920', 'Symbol922', 'Symbol924', 'Symbol926', 'Symbol928', 'Symbol930', 'Symbol932', 'Symbol934',
]);
/** Definitions and frame plans are shared across fighters; generated data is immutable. */
function getDefinitions(parts) {
    if (!parts)
        return emptyDefinitions;
    let indexed = definitions.get(parts);
    if (!indexed) {
        indexed = new Map(parts.map((part) => [part.name, part]));
        definitions.set(parts, indexed);
    }
    return indexed;
}
function singleSvg(symbol) {
    if (singleSvgs.has(symbol))
        return singleSvgs.get(symbol) ?? undefined;
    let result;
    // Colorizing a single unmodified SVG can be cached as a texture. Groups with
    // masks, transforms, nested selectors, or effects still use compositing filters.
    if (symbol.frames?.length === 1 && symbol.frames[0].length === 1) {
        const part = symbol.frames[0][0];
        if (!part.transform && !part.colorTransform && !part.colorIdx && !part.partIdx
            && !part.filters && !part.maskedBy && !part.isMask) {
            const child = getDefinitions(symbol.parts).get(part.name);
            result = child?.type === 'svg' ? child : child ? singleSvg(child) : undefined;
        }
    }
    singleSvgs.set(symbol, result ?? null);
    return result;
}
function getFramePlan(symbol, frame) {
    const placements = symbol.frames?.[frame];
    if (!placements?.length)
        return emptyFrame;
    let plan = plans.get(placements);
    if (plan)
        return plan;
    const indexed = getDefinitions(symbol.parts);
    const occurrences = new Map();
    plan = [];
    for (let index = 0; index < placements.length; index++) {
        const part = placements[index];
        if (part.isMask)
            continue;
        const definition = indexed.get(part.name);
        if (!definition)
            throw new Error(`Part ${part.name} not found in ${symbol.name}`);
        const occurrence = occurrences.get(part.name) ?? 0;
        occurrences.set(part.name, occurrence + 1);
        const maskName = part.maskedBy ? `Symbol${part.maskedBy}` : undefined;
        const maskPlacement = maskName ? placements.find((candidate) => candidate.name === maskName) : undefined;
        if (maskName && !maskPlacement)
            throw new Error(`Mask ${maskName} not found`);
        plan.push({
            placement: part, definition, occurrence, zIndex: placements.length - index,
            // Serialize source effects once, never in the animation traversal.
            filterKey: part.colorTransform || part.filters
                ? JSON.stringify([part.colorTransform, part.filters]) : undefined,
            coloredSvg: part.colorIdx && !part.filters && definition.type === 'symbol'
                ? singleSvg(definition) : undefined,
            furSvg: furParts.has(part.name) && definition.type === 'symbol' ? singleSvg(definition) : undefined,
            mask: maskName ? { name: maskName, transform: maskPlacement.transform } : undefined,
        });
    }
    plans.set(placements, plan);
    return plan;
}

var _FighterHolder_instances, _a, _FighterHolder_sharedSvgTextureCache, _FighterHolder_sharedSvgLoadEntries, _FighterHolder_sharedColoredTextures, _FighterHolder_animationType, _FighterHolder_colors, _FighterHolder_parts, _FighterHolder_colorOffset, _FighterHolder_furColor, _FighterHolder_renderContainer, _FighterHolder_animationSymbol, _FighterHolder_isAirborn, _FighterHolder_scale, _FighterHolder_playing, _FighterHolder_frame, _FighterHolder_displayedFrame, _FighterHolder_displayedWeapon, _FighterHolder_displayedShield, _FighterHolder_previousFrame, _FighterHolder_timer, _FighterHolder_baseAnimationSpeed, _FighterHolder_svgTexturesByLabel, _FighterHolder_svgDataByLabel, _FighterHolder_svgsByLabel, _FighterHolder_maskSvgsByLabel, _FighterHolder_containerPoolByParent, _FighterHolder_allPooledContainers, _FighterHolder_frameCount, _FighterHolder_usedSvgs, _FighterHolder_usedMaskSvgs, _FighterHolder_furLayers, _FighterHolder_placementFilters, _FighterHolder_renderer, _FighterHolder_coloredTextures, _FighterHolder_placementMatrix, _FighterHolder_tickerHandler, _FighterHolder_appTicker, _FighterHolder_isDestroyed, _FighterHolder_triggerEvents, _FighterHolder_collectSvgsToLoad, _FighterHolder_loadSvgs, _FighterHolder_prepareFrameRender, _FighterHolder_dressPetHead, _FighterHolder_dressHead, _FighterHolder_acquireContainer, _FighterHolder_acquireSvgSprite, _FighterHolder_acquireMaskSvgSprite, _FighterHolder_selectPartFrame, _FighterHolder_applyPlacementFilters, _FighterHolder_getColoredTexture, _FighterHolder_releaseColoredTexture, _FighterHolder_displayFrame;
const ANIMATIONS = {
    male: {
        idle: symbolData_cjs.Symbol475,
        monk: symbolData_cjs.Symbol476,
        fist: symbolData_cjs.Symbol478,
        arrive: symbolData_cjs.Symbol479,
        'hit-0': symbolData_cjs.Symbol488,
        'hit-1': symbolData_cjs.Symbol489,
        'hit-2': symbolData_cjs.Symbol490,
        run: symbolData_cjs.Symbol491,
        equip: symbolData_cjs.Symbol493,
        evade: symbolData_cjs.Symbol494,
        block: symbolData_cjs.Symbol495,
        trash: symbolData_cjs.Symbol496,
        death: symbolData_cjs.Symbol497,
        estoc: symbolData_cjs.Symbol498,
        slash: symbolData_cjs.Symbol503,
        throw: symbolData_cjs.Symbol505,
        'prepare-throw': symbolData_cjs.Symbol506,
        grab: symbolData_cjs.Symbol507,
        steal: symbolData_cjs.Symbol508,
        grabbed: symbolData_cjs.Symbol509,
        stolen: symbolData_cjs.Symbol510,
        trapped: symbolData_cjs.Symbol513,
        drink: symbolData_cjs.Symbol516,
        strengthen: symbolData_cjs.Symbol517,
        whip: symbolData_cjs.Symbol541,
        launch: symbolData_cjs.Symbol542,
        win: symbolData_cjs.Symbol543,
        train: symbolData_cjs.Symbol544,
        train2: symbolData_cjs.Symbol545,
        eat: symbolData_cjs.Symbol546,
        attack: null,
        hit: null,
    },
    female: {
        idle: symbolData_cjs.Symbol846,
        monk: symbolData_cjs.Symbol847,
        fist: symbolData_cjs.Symbol848,
        arrive: symbolData_cjs.Symbol849,
        hit: symbolData_cjs.Symbol851,
        run: symbolData_cjs.Symbol854,
        equip: symbolData_cjs.Symbol855,
        evade: symbolData_cjs.Symbol856,
        block: symbolData_cjs.Symbol857,
        trash: symbolData_cjs.Symbol858,
        death: symbolData_cjs.Symbol859,
        estoc: symbolData_cjs.Symbol860,
        slash: symbolData_cjs.Symbol861,
        throw: symbolData_cjs.Symbol863,
        'prepare-throw': symbolData_cjs.Symbol864,
        grab: symbolData_cjs.Symbol865,
        steal: symbolData_cjs.Symbol866,
        grabbed: symbolData_cjs.Symbol867,
        stolen: symbolData_cjs.Symbol868,
        trapped: symbolData_cjs.Symbol869,
        drink: symbolData_cjs.Symbol870,
        strengthen: symbolData_cjs.Symbol871,
        whip: symbolData_cjs.Symbol875,
        launch: symbolData_cjs.Symbol876,
        win: symbolData_cjs.Symbol877,
        train: symbolData_cjs.Symbol878,
        train2: symbolData_cjs.Symbol879,
        eat: symbolData_cjs.Symbol880,
        attack: null,
        'hit-0': null,
        'hit-1': null,
        'hit-2': null,
    },
    dog: {
        idle: symbolData_cjs.Symbol894,
        attack: symbolData_cjs.Symbol903,
        arrive: symbolData_cjs.Symbol904,
        hit: symbolData_cjs.Symbol905,
        run: symbolData_cjs.Symbol906,
        evade: symbolData_cjs.Symbol907,
        death: symbolData_cjs.Symbol910,
        grab: symbolData_cjs.Symbol911,
        grabbed: symbolData_cjs.Symbol912,
        trapped: symbolData_cjs.Symbol913,
        block: null,
        drink: null,
        'hit-0': null,
        'hit-1': null,
        'hit-2': null,
        equip: null,
        estoc: null,
        fist: null,
        launch: null,
        monk: null,
        'prepare-throw': null,
        slash: null,
        steal: null,
        strengthen: null,
        throw: null,
        trash: null,
        whip: null,
        win: null,
        train: null,
        train2: null,
        eat: null,
        stolen: null,
    },
    bear: {
        idle: symbolData_cjs.Symbol935,
        attack: symbolData_cjs.Symbol936,
        arrive: symbolData_cjs.Symbol937,
        hit: symbolData_cjs.Symbol938,
        run: symbolData_cjs.Symbol939,
        evade: symbolData_cjs.Symbol940,
        death: symbolData_cjs.Symbol941,
        grab: symbolData_cjs.Symbol942,
        grabbed: symbolData_cjs.Symbol943,
        trapped: symbolData_cjs.Symbol944,
        block: null,
        drink: null,
        'hit-0': null,
        'hit-1': null,
        'hit-2': null,
        equip: null,
        estoc: null,
        fist: null,
        launch: null,
        monk: null,
        'prepare-throw': null,
        slash: null,
        steal: null,
        strengthen: null,
        throw: null,
        trash: null,
        whip: null,
        win: null,
        train: null,
        train2: null,
        eat: null,
        stolen: null,
    },
};
const LOOP_START = {
    male: {
        idle: 0,
        monk: 6,
        run: 0,
        death: 24,
        trapped: 11,
        train: null,
        train2: null,
        'hit-0': null,
        'hit-1': null,
        'hit-2': null,
        'prepare-throw': null,
        grab: null,
        grabbed: null,
        stolen: null,
        steal: null,
        drink: null,
        strengthen: null,
        whip: null,
        launch: null,
        win: null,
        eat: null,
        arrive: null,
        fist: null,
        estoc: null,
        slash: null,
        throw: null,
        trash: null,
        equip: null,
        block: null,
        evade: null,
        attack: null,
        hit: null,
    },
    female: {
        idle: 0,
        monk: 12,
        run: 0,
        death: 24,
        trapped: 11,
        train: null,
        train2: null,
        'hit-0': null,
        'hit-1': null,
        'hit-2': null,
        'prepare-throw': null,
        grab: null,
        grabbed: null,
        stolen: null,
        steal: null,
        drink: null,
        strengthen: null,
        whip: null,
        launch: null,
        win: null,
        eat: null,
        arrive: null,
        fist: null,
        estoc: null,
        slash: null,
        throw: null,
        trash: null,
        equip: null,
        block: null,
        evade: null,
        attack: null,
        hit: null,
    },
    dog: {
        idle: 0,
        run: 0,
        evade: 0,
        trapped: 11,
        'hit-0': null,
        'hit-1': null,
        'hit-2': null,
        'prepare-throw': null,
        grab: null,
        grabbed: null,
        stolen: null,
        steal: null,
        drink: null,
        strengthen: null,
        whip: null,
        launch: null,
        win: null,
        eat: null,
        arrive: null,
        fist: null,
        estoc: null,
        slash: null,
        throw: null,
        trash: null,
        equip: null,
        block: null,
        attack: null,
        hit: null,
        death: null,
        monk: null,
        train: null,
        train2: null,
    },
    bear: {
        idle: 0,
        run: 0,
        trapped: 11,
        'hit-0': null,
        'hit-1': null,
        'hit-2': null,
        'prepare-throw': null,
        grab: null,
        grabbed: null,
        stolen: null,
        steal: null,
        drink: null,
        strengthen: null,
        whip: null,
        launch: null,
        win: null,
        eat: null,
        arrive: null,
        fist: null,
        estoc: null,
        slash: null,
        throw: null,
        trash: null,
        equip: null,
        block: null,
        attack: null,
        hit: null,
        death: null,
        monk: null,
        train: null,
        train2: null,
        evade: null,
    },
};
const ANIMATION_SYMBOL_NAMES = {
    male: Object.values(ANIMATIONS.male).filter(Boolean).map((a) => a?.name ?? ''),
    female: Object.values(ANIMATIONS.female).filter(Boolean).map((a) => a?.name ?? ''),
    dog: Object.values(ANIMATIONS.dog).filter(Boolean).map((a) => a?.name ?? ''),
    bear: Object.values(ANIMATIONS.bear).filter(Boolean).map((a) => a?.name ?? ''),
};
const WEAPON_SYMBOL = 'Symbol68';
const SHIELD_SYMBOL = {
    male: 'Symbol472',
    female: 'Symbol472',
    dog: '',
    bear: '',
};
const WEAPON_FRAMES = [
    null,
    'knife',
    'broadsword',
    'lance',
    'baton',
    'trident',
    'hatchet',
    'scimitar',
    'axe',
    'sword',
    'fan',
    'shuriken',
    null,
    'bumps',
    'morningStar',
    'mammothBone',
    'flail',
    'whip',
    'sai',
    'leek',
    'mug',
    'fryingPan',
    'piopio',
    'halbard',
    'trombone',
    'keyboard',
    'noodleBowl',
    'racquet',
];
const SCALE = 1;
// Brim center and signed scales in each pet head's local coordinates.
const PET_HATS = new Map([
    ['Symbol893', { x: 0, y: -5, sx: 0.145, sy: 0.145 }],
    ['Symbol909', { x: 0, y: 4, sx: 0.145, sy: -0.145 }], // Fallen dog
    ['Symbol934', { x: 1, y: -7, sx: -0.3, sy: 0.30 }], // Bear faces right
]);
const matrixFromObject = (obj, scale = 1) => new pixi_js.Matrix(obj?.a ?? 1, obj?.b ?? 0, obj?.c ?? 0, obj?.d ?? 1, (obj?.tx ?? 0) * scale, (obj?.ty ?? 0) * scale);
const multiplyMatrices = (left, right) => new pixi_js.Matrix(left.a * right.a + left.c * right.b, left.b * right.a + left.d * right.b, left.a * right.c + left.c * right.d, left.b * right.c + left.d * right.d, left.a * right.tx + left.c * right.ty + left.tx, left.b * right.tx + left.d * right.ty + left.ty);
// Largest stretch of a transform, including rotation, skew and reflection.
const getMatrixScale = ({ a, b, c, d }) => {
    const xSquared = a * a + b * b;
    const ySquared = c * c + d * d;
    const cross = a * c + b * d;
    return Math.sqrt((xSquared + ySquared + Math.hypot(xSquared - ySquared, 2 * cross)) / 2);
};
class FighterHolder {
    constructor(app, fighter, speed, scale = 1) {
        _FighterHolder_instances.add(this);
        _FighterHolder_animationType.set(this, void 0);
        _FighterHolder_colors.set(this, void 0);
        _FighterHolder_parts.set(this, void 0);
        _FighterHolder_colorOffset.set(this, void 0);
        _FighterHolder_furColor.set(this, void 0);
        // Those can change mid-fight
        this.animation = 'arrive';
        this.seekPose = {
            animation: 'idle',
            visible: true,
            airborne: false,
            hypnotised: false,
        };
        this.shield = false;
        this.weapon = null;
        _FighterHolder_renderContainer.set(this, new pixi_js.Container());
        _FighterHolder_animationSymbol.set(this, null);
        this.shadow = new pixi_js.Container();
        _FighterHolder_isAirborn.set(this, false);
        _FighterHolder_scale.set(this, 1);
        _FighterHolder_playing.set(this, true);
        _FighterHolder_frame.set(this, 0);
        _FighterHolder_displayedFrame.set(this, 0);
        _FighterHolder_displayedWeapon.set(this, null);
        _FighterHolder_displayedShield.set(this, false);
        _FighterHolder_previousFrame.set(this, -1);
        _FighterHolder_timer.set(this, 0);
        _FighterHolder_baseAnimationSpeed.set(this, 1);
        this.svgs = [];
        _FighterHolder_svgTexturesByLabel.set(this, new Map());
        _FighterHolder_svgDataByLabel.set(this, new Map());
        _FighterHolder_svgsByLabel.set(this, new Map());
        _FighterHolder_maskSvgsByLabel.set(this, new Map());
        _FighterHolder_containerPoolByParent.set(this, new WeakMap());
        _FighterHolder_allPooledContainers.set(this, []);
        _FighterHolder_frameCount.set(this, 0);
        _FighterHolder_usedSvgs.set(this, {});
        _FighterHolder_usedMaskSvgs.set(this, {});
        _FighterHolder_furLayers.set(this, void 0);
        _FighterHolder_placementFilters.set(this, new WeakMap());
        _FighterHolder_renderer.set(this, void 0);
        _FighterHolder_coloredTextures.set(this, new Map());
        _FighterHolder_placementMatrix.set(this, new pixi_js.Matrix());
        _FighterHolder_tickerHandler.set(this, null);
        _FighterHolder_appTicker.set(this, null);
        _FighterHolder_isDestroyed.set(this, false);
        this.loaded = false;
        // Events
        this.events = {};
        this.onceEvents = {};
        _FighterHolder_triggerEvents.set(this, (event) => {
            // Trigger events
            if (this.events[event]) {
                for (const callback of this.events[event] ?? []) {
                    callback(event);
                }
            }
            // Trigger once events
            if (this.onceEvents[event]) {
                for (const callback of this.onceEvents[event] ?? []) {
                    callback(event);
                }
                delete this.onceEvents[event];
            }
            // Trigger global events
            if (this.events['*']) {
                for (const callback of this.events['*']) {
                    callback(event);
                }
            }
            // Trigger global once events
            if (this.onceEvents['*']) {
                for (const callback of this.onceEvents['*']) {
                    callback(event);
                }
                delete this.onceEvents['*'];
            }
        });
        _FighterHolder_collectSvgsToLoad.set(this, (svgsToLoadByName, parts, frame = [], parentTransform = new pixi_js.Matrix(), resolution = 1) => {
            frame.forEach((framePart) => {
                const symbol = getDefinitions(parts).get(framePart.name);
                if (!symbol) {
                    throw new Error(`Part ${framePart.name} not found in symbol parts`);
                }
                // Compose the entire placement chain, just as #displayFrame does. Small
                // source shapes can be enlarged several times by nested timeline symbols.
                const transform = framePart.transform
                    ? multiplyMatrices(parentTransform, matrixFromObject(framePart.transform))
                    : parentTransform;
                // SVG
                if (symbol.type === 'svg') {
                    const size = SCALE * __classPrivateFieldGet(this, _FighterHolder_scale, "f");
                    // Integer resolution buckets share textures between similar placements.
                    // Texture resolution changes pixel density, preserving logical size/offsets.
                    const renderScale = Math.max(1, Math.ceil(size * getMatrixScale(transform) * resolution));
                    const existing = svgsToLoadByName.get(symbol.name);
                    if (!existing || renderScale > existing.renderScale) {
                        svgsToLoadByName.set(symbol.name, {
                            svg: symbol,
                            renderScale,
                            minimumPixels: size * resolution,
                        });
                    }
                }
                else {
                    // Get frames to load
                    let framesToLoad = [];
                    // If symbol has partIdx, only load the corresponding frame
                    const partIdx = framePart.partIdx;
                    if (partIdx) {
                        const partValue = __classPrivateFieldGet(this, _FighterHolder_parts, "f")[partIdx.substring(1)];
                        if (partValue === undefined) {
                            throw new Error(`Part ${partIdx.substring(1)} not found in fighter config`);
                        }
                        framesToLoad = [__classPrivateFieldGet(this, _FighterHolder_instances, "m", _FighterHolder_selectPartFrame).call(this, symbol, partValue)];
                    }
                    else if (symbol.name === WEAPON_SYMBOL) {
                        // Load all weapon frames
                        framesToLoad = WEAPON_FRAMES.map((_, index) => index);
                    }
                    else if (symbol.name === 'Symbol526') {
                        // Special case for whip animation
                        framesToLoad = [16];
                    }
                    else {
                        // Load only the first frame
                        framesToLoad = [0];
                    }
                    // For each frame, load the corresponding SVGs
                    for (const frameIdx of framesToLoad) {
                        const currentFrame = symbol.frames?.[frameIdx];
                        if (!currentFrame) {
                            continue;
                        }
                        __classPrivateFieldGet(this, _FighterHolder_collectSvgsToLoad, "f").call(this, svgsToLoadByName, symbol.parts, currentFrame, transform, resolution);
                    }
                }
            });
        });
        _FighterHolder_loadSvgs.set(this, async (svgsToLoad) => {
            const loadingSvgs = [];
            const getTexture = ({ svg, renderScale, minimumPixels }, cacheKey) => {
                const cached = __classPrivateFieldGet(_a, _a, "f", _FighterHolder_sharedSvgTextureCache).get(cacheKey);
                if (cached) {
                    return cached;
                }
                const svgDataUrl = prepareSvg(svg, renderScale, minimumPixels);
                const loadPromise = pixi_js.Assets.load({
                    src: svgDataUrl,
                    data: {
                        parseAsGraphicsContext: false,
                        resolution: renderScale,
                    },
                }).catch((error) => {
                    console.error('Error creating SVG texture via Assets.load', error, svg.name);
                    try {
                        return pixi_js.Texture.from(svgDataUrl);
                    }
                    catch (fallbackError) {
                        console.error('Error creating fallback SVG texture', fallbackError, svg.name);
                        return null;
                    }
                });
                __classPrivateFieldGet(_a, _a, "f", _FighterHolder_sharedSvgTextureCache).set(cacheKey, loadPromise);
                return loadPromise;
            };
            for (const svgToLoad of svgsToLoad) {
                const { svg, renderScale, minimumPixels } = svgToLoad;
                loadingSvgs.push(new Promise((resolve) => {
                    const cacheKey = `${svg.name}|${renderScale}|${minimumPixels}`;
                    getTexture(svgToLoad, cacheKey)
                        .then((texture) => {
                        if (texture) {
                            __classPrivateFieldGet(this, _FighterHolder_svgTexturesByLabel, "f").set(svg.name, texture);
                            __classPrivateFieldGet(this, _FighterHolder_svgDataByLabel, "f").set(svg.name, svg);
                        }
                    })
                        .finally(() => {
                        resolve();
                    });
                }));
            }
            await Promise.all(loadingSvgs);
        });
        _FighterHolder_prepareFrameRender.set(this, () => {
            for (const svg of this.svgs) {
                svg.visible = false;
                svg.renderable = true;
                svg.mask = null;
                svg.alpha = 1;
                svg.tint = 0xFFFFFF;
            }
            for (const maskGroup of __classPrivateFieldGet(this, _FighterHolder_maskSvgsByLabel, "f").values()) {
                for (const maskSvg of maskGroup) {
                    maskSvg.visible = false;
                    maskSvg.renderable = false;
                    maskSvg.mask = null;
                }
            }
            for (const container of __classPrivateFieldGet(this, _FighterHolder_allPooledContainers, "f")) {
                container.visible = false;
                container.mask = null;
                container.alpha = 1;
            }
        });
        _FighterHolder_acquireContainer.set(this, (label, parent, index) => {
            let poolsByLabel = __classPrivateFieldGet(this, _FighterHolder_containerPoolByParent, "f").get(parent);
            if (!poolsByLabel) {
                poolsByLabel = new Map();
                __classPrivateFieldGet(this, _FighterHolder_containerPoolByParent, "f").set(parent, poolsByLabel);
            }
            let containers = poolsByLabel.get(label);
            if (!containers) {
                containers = [];
                poolsByLabel.set(label, containers);
            }
            let container = containers[index];
            if (!container) {
                container = new pixi_js.Container();
                container.sortableChildren = true;
                container.label = label;
                container.visible = false;
                containers.push(container);
                __classPrivateFieldGet(this, _FighterHolder_allPooledContainers, "f").push(container);
                // Pools are scoped to a parent, so placement and decoration happen once.
                const hat = __classPrivateFieldGet(this, _FighterHolder_svgTexturesByLabel, "f").get(symbolData_cjs.santaHat.name);
                if (hat && (label === 'Symbol410' || label === 'Symbol806')) {
                    __classPrivateFieldGet(this, _FighterHolder_instances, "m", _FighterHolder_dressHead).call(this, parent, hat, label === 'Symbol410' ? 'male' : 'female').addChild(container);
                }
                else {
                    (__classPrivateFieldGet(this, _FighterHolder_furLayers, "f")?.get(parent) ?? parent).addChild(container);
                    if (hat && (__classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'dog' || __classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'bear')) {
                        __classPrivateFieldGet(this, _FighterHolder_instances, "m", _FighterHolder_dressPetHead).call(this, container, hat);
                    }
                }
            }
            return container;
        });
        _FighterHolder_acquireSvgSprite.set(this, (svgName, parent) => {
            const usedCount = __classPrivateFieldGet(this, _FighterHolder_usedSvgs, "f")[svgName] ?? 0;
            let sprites = __classPrivateFieldGet(this, _FighterHolder_svgsByLabel, "f").get(svgName);
            if (!sprites) {
                sprites = [];
                __classPrivateFieldGet(this, _FighterHolder_svgsByLabel, "f").set(svgName, sprites);
            }
            let sprite = sprites[usedCount];
            if (!sprite) {
                const texture = __classPrivateFieldGet(this, _FighterHolder_svgTexturesByLabel, "f").get(svgName);
                const svgData = __classPrivateFieldGet(this, _FighterHolder_svgDataByLabel, "f").get(svgName);
                if (!texture || !svgData) {
                    throw new Error(`Sprite ${svgName} texture not found`);
                }
                const size = SCALE * __classPrivateFieldGet(this, _FighterHolder_scale, "f");
                sprite = new pixi_js.Sprite(texture);
                sprite.label = svgName;
                sprite.scale.set(size);
                sprite.visible = false;
                if (svgData.offset) {
                    sprite.x = -(svgData.offset.x ?? 0) * size;
                    sprite.y = -(svgData.offset.y ?? 0) * size;
                }
                sprites.push(sprite);
                this.svgs.push(sprite);
            }
            if (sprite.parent !== parent) {
                parent.addChild(sprite);
            }
            __classPrivateFieldGet(this, _FighterHolder_usedSvgs, "f")[svgName] = usedCount + 1;
            return sprite;
        });
        _FighterHolder_acquireMaskSvgSprite.set(this, (svgName, parent) => {
            const usedCount = __classPrivateFieldGet(this, _FighterHolder_usedMaskSvgs, "f")[svgName] ?? 0;
            let sprites = __classPrivateFieldGet(this, _FighterHolder_maskSvgsByLabel, "f").get(svgName);
            if (!sprites) {
                sprites = [];
                __classPrivateFieldGet(this, _FighterHolder_maskSvgsByLabel, "f").set(svgName, sprites);
            }
            let sprite = sprites[usedCount];
            if (!sprite) {
                const texture = __classPrivateFieldGet(this, _FighterHolder_svgTexturesByLabel, "f").get(svgName);
                const svgData = __classPrivateFieldGet(this, _FighterHolder_svgDataByLabel, "f").get(svgName);
                if (!texture || !svgData) {
                    throw new Error(`Mask sprite ${svgName} texture not found`);
                }
                const size = SCALE * __classPrivateFieldGet(this, _FighterHolder_scale, "f");
                sprite = new pixi_js.Sprite(texture);
                sprite.label = svgName;
                sprite.scale.set(size);
                sprite.visible = false;
                sprite.renderable = false;
                if (svgData.offset) {
                    sprite.x = -(svgData.offset.x ?? 0) * size;
                    sprite.y = -(svgData.offset.y ?? 0) * size;
                }
                sprites.push(sprite);
            }
            if (sprite.parent !== parent) {
                parent.addChild(sprite);
            }
            __classPrivateFieldGet(this, _FighterHolder_usedMaskSvgs, "f")[svgName] = usedCount + 1;
            return sprite;
        });
        _FighterHolder_displayFrame.set(this, (container, symbol, placement, coloredTexture) => {
            if (!symbol)
                return;
            if (symbol.type === 'svg') {
                const sprite = __classPrivateFieldGet(this, _FighterHolder_acquireSvgSprite, "f").call(this, symbol.name, container);
                sprite.texture = coloredTexture ?? __classPrivateFieldGet(this, _FighterHolder_svgTexturesByLabel, "f").get(symbol.name);
                sprite.visible = symbol.name === SHIELD_SYMBOL[__classPrivateFieldGet(this, _FighterHolder_animationType, "f")]
                    ? this.shield
                    : this.weapon !== null || symbol.name !== 'Symbol39';
                return;
            }
            let frame = 0;
            if (placement?.partIdx) {
                const key = placement.partIdx.substring(1);
                const value = __classPrivateFieldGet(this, _FighterHolder_parts, "f")[key];
                if (value === undefined)
                    throw new Error(`Part ${key} not found in fighter config`);
                frame = __classPrivateFieldGet(this, _FighterHolder_instances, "m", _FighterHolder_selectPartFrame).call(this, symbol, value);
            }
            else if (symbol.name === WEAPON_SYMBOL) {
                frame = WEAPON_FRAMES.indexOf(this.weapon);
            }
            else if (symbol.name === 'Symbol526') {
                frame = 16;
            }
            else if (ANIMATION_SYMBOL_NAMES[__classPrivateFieldGet(this, _FighterHolder_animationType, "f")].includes(symbol.name)) {
                frame = Math.floor(__classPrivateFieldGet(this, _FighterHolder_frame, "f"));
            }
            for (const planned of getFramePlan(symbol, frame)) {
                const { placement: part, definition } = planned;
                if (definition.type === 'svg') {
                    __classPrivateFieldGet(this, _FighterHolder_displayFrame, "f").call(this, container, definition, part, coloredTexture);
                    continue;
                }
                const child = __classPrivateFieldGet(this, _FighterHolder_acquireContainer, "f").call(this, part.name, container, planned.occurrence);
                const transform = part.transform;
                const size = SCALE * __classPrivateFieldGet(this, _FighterHolder_scale, "f");
                child.setFromMatrix(__classPrivateFieldGet(this, _FighterHolder_placementMatrix, "f").set(transform?.a ?? 1, transform?.b ?? 0, transform?.c ?? 0, transform?.d ?? 1, (transform?.tx ?? 0) * size, (transform?.ty ?? 0) * size));
                child.zIndex = planned.zIndex;
                child.blendMode = part.blendMode ?? 'normal';
                child.visible = true;
                // Color selectors, color transforms, and effects belong to the placement,
                // so two instances of one definition can have different appearances.
                let nextTexture = coloredTexture;
                if (planned.furSvg && __classPrivateFieldGet(this, _FighterHolder_furColor, "f")) {
                    nextTexture = __classPrivateFieldGet(this, _FighterHolder_instances, "m", _FighterHolder_getColoredTexture).call(this, planned.furSvg, __classPrivateFieldGet(this, _FighterHolder_furColor, "f"), true);
                }
                else if (planned.coloredSvg) {
                    const color = __classPrivateFieldGet(this, _FighterHolder_colors, "f")[part.colorIdx.slice(1)];
                    if (!color)
                        throw new Error(`Color ${part.colorIdx} not found`);
                    nextTexture = __classPrivateFieldGet(this, _FighterHolder_instances, "m", _FighterHolder_getColoredTexture).call(this, planned.coloredSvg, color);
                    if (child.filters?.length)
                        child.filters = null;
                }
                else if (part.colorTransform || part.colorIdx || part.filters) {
                    __classPrivateFieldGet(this, _FighterHolder_instances, "m", _FighterHolder_applyPlacementFilters).call(this, __classPrivateFieldGet(this, _FighterHolder_furLayers, "f")?.get(child) ?? child, planned);
                }
                else if (child.filters?.length) {
                    child.filters = null;
                }
                if (planned.mask) {
                    const { name, transform: maskTransform } = planned.mask;
                    const mask = __classPrivateFieldGet(this, _FighterHolder_acquireMaskSvgSprite, "f").call(this, name, container);
                    const artwork = __classPrivateFieldGet(this, _FighterHolder_svgDataByLabel, "f").get(name);
                    if (!artwork)
                        throw new Error(`Mask ${name} not found`);
                    const size = SCALE * __classPrivateFieldGet(this, _FighterHolder_scale, "f");
                    const origin = new pixi_js.Matrix(size, 0, 0, size, -artwork.offset.x * size, -artwork.offset.y * size);
                    mask.setFromMatrix(multiplyMatrices(matrixFromObject(maskTransform, size), origin));
                    mask.visible = true;
                    mask.renderable = false;
                    // Flash masks use coverage, regardless of the shape's fill color.
                    // Symbol39 is green, so Pixi's default red-channel mask is empty.
                    child.setMask({ mask, channel: 'alpha' });
                }
                else {
                    child.mask = null;
                }
                __classPrivateFieldGet(this, _FighterHolder_displayFrame, "f").call(this, child, definition, part, nextTexture);
            }
        });
        this.once = (event, callback) => {
            if (!this.onceEvents[event]) {
                this.onceEvents[event] = [];
            }
            (this.onceEvents[event] ?? []).push(callback);
        };
        this.on = (event, callback) => {
            if (!this.events[event]) {
                this.events[event] = [];
            }
            (this.events[event] ?? []).push(callback);
        };
        this.play = () => {
            __classPrivateFieldSet(this, _FighterHolder_playing, true, "f");
        };
        this.pause = () => {
            __classPrivateFieldSet(this, _FighterHolder_playing, false, "f");
        };
        this.waitForEvent = async (event) => new Promise((resolve) => {
            this.once(event, () => {
                resolve();
            });
        });
        // Stop / restart actualizing zIndex
        this.setAirborn = (airborn, seeking = false) => {
            this.seekPose.airborne = airborn;
            if (seeking)
                return;
            if (!airborn) {
                this.shadow.alpha = 1;
                this.shadow.y = 0;
                this.shadow.scale.set(1, 1);
                this.container.zIndex = this.container.y;
            }
            __classPrivateFieldSet(this, _FighterHolder_isAirborn, airborn, "f");
        };
        this.destroy = () => {
            if (__classPrivateFieldGet(this, _FighterHolder_isDestroyed, "f")) {
                return;
            }
            __classPrivateFieldSet(this, _FighterHolder_isDestroyed, true, "f");
            this.pause();
            // Remove ticker handler to avoid leaked callbacks
            if (__classPrivateFieldGet(this, _FighterHolder_appTicker, "f") && __classPrivateFieldGet(this, _FighterHolder_tickerHandler, "f")) {
                try {
                    __classPrivateFieldGet(this, _FighterHolder_appTicker, "f").remove(__classPrivateFieldGet(this, _FighterHolder_tickerHandler, "f"));
                }
                catch (e) {
                    console.error('Error removing ticker handler', e);
                }
                __classPrivateFieldSet(this, _FighterHolder_tickerHandler, null, "f");
                __classPrivateFieldSet(this, _FighterHolder_appTicker, null, "f");
            }
            // Filters are owned by pooled placements, while SVG textures are shared.
            for (const variants of __classPrivateFieldGet(this, _FighterHolder_coloredTextures, "f").values()) {
                for (const entry of variants.values()) {
                    __classPrivateFieldGet(this, _FighterHolder_instances, "m", _FighterHolder_releaseColoredTexture).call(this, entry);
                }
            }
            __classPrivateFieldGet(this, _FighterHolder_coloredTextures, "f").clear();
            for (const container of __classPrivateFieldGet(this, _FighterHolder_allPooledContainers, "f")) {
                const target = __classPrivateFieldGet(this, _FighterHolder_furLayers, "f")?.get(container) ?? container;
                for (const filter of __classPrivateFieldGet(this, _FighterHolder_placementFilters, "f").get(target)?.filters ?? [])
                    filter.destroy();
            }
            // Destroy container and its children
            try {
                this.container.destroy({ children: true, texture: false });
            }
            catch (e) {
                console.error('Error destroying container', e);
            }
            // Clear svg sprite references to allow GC; do not destroy their textures here.
            this.svgs = [];
            __classPrivateFieldGet(this, _FighterHolder_svgTexturesByLabel, "f").clear();
            __classPrivateFieldGet(this, _FighterHolder_svgDataByLabel, "f").clear();
            __classPrivateFieldGet(this, _FighterHolder_svgsByLabel, "f").clear();
            __classPrivateFieldGet(this, _FighterHolder_maskSvgsByLabel, "f").clear();
            __classPrivateFieldSet(this, _FighterHolder_allPooledContainers, [], "f");
            __classPrivateFieldSet(this, _FighterHolder_containerPoolByParent, new WeakMap(), "f");
            __classPrivateFieldSet(this, _FighterHolder_placementFilters, new WeakMap(), "f");
        };
        this.type = fighter.type;
        __classPrivateFieldSet(this, _FighterHolder_renderer, app.renderer, "f");
        this.name = fighter.name;
        this.shield = fighter.shield;
        this.weapon = null;
        this.idleAnimation = fighter.idleAnimation ?? 'idle';
        __classPrivateFieldSet(this, _FighterHolder_colors, { ...fighter.colors }, "f");
        __classPrivateFieldSet(this, _FighterHolder_parts, { ...fighter.parts }, "f");
        __classPrivateFieldSet(this, _FighterHolder_colorOffset, fighter.colorOffset ? { ...fighter.colorOffset } : undefined, "f");
        if (fighter.furColor !== undefined && (fighter.model === 'dog' || fighter.model === 'bear')) {
            if (!/^#[0-9a-f]{6}$/i.test(fighter.furColor))
                throw new Error('Expected furColor in #rrggbb format');
            __classPrivateFieldSet(this, _FighterHolder_furColor, fighter.furColor.toLowerCase(), "f");
        }
        this.speed = speed;
        // Apply custom scale
        __classPrivateFieldSet(this, _FighterHolder_scale, scale, "f");
        __classPrivateFieldSet(this, _FighterHolder_animationType, fighter.model, "f");
        // Get all animations
        const animationsByType = Object.values(ANIMATIONS[__classPrivateFieldGet(this, _FighterHolder_animationType, "f")]);
        const symbolContainer = new pixi_js.Container();
        symbolContainer.sortableChildren = true;
        symbolContainer.x = 0;
        symbolContainer.y = 0;
        // Handle team side
        symbolContainer.scale.x = fighter.team === 'L' ? 1 : -1;
        // Reverse X for dog
        if (__classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'dog') {
            symbolContainer.scale.x *= -1;
        }
        this.container = symbolContainer;
        __classPrivateFieldGet(this, _FighterHolder_renderContainer, "f").sortableChildren = true;
        __classPrivateFieldGet(this, _FighterHolder_renderContainer, "f").visible = true;
        this.container.addChild(__classPrivateFieldGet(this, _FighterHolder_renderContainer, "f"));
        // Dimensions supplied by the caller are unscaled logical dimensions.
        const fighterModelType = fighter.model === 'male' || fighter.model === 'female'
            ? 'brute' : fighter.model;
        this.baseWidth = fighter.width * SCALE * __classPrivateFieldGet(this, _FighterHolder_scale, "f");
        this.baseHeight = fighter.height * SCALE * __classPrivateFieldGet(this, _FighterHolder_scale, "f");
        this.container.filters = fighter.filters ? [...fighter.filters] : null;
        // Create Shadow Graphics
        const shadowGraphics = new pixi_js.Graphics()
            .ellipse(0, 0, 30, 10)
            .fill({ color: 0x000000, alpha: 0.4 });
        // Create Shadow Sprite
        const shadowSprite = new pixi_js.Sprite();
        shadowSprite.texture = app.renderer.generateTexture(shadowGraphics);
        shadowSprite.anchor.set(0.5, 0.5);
        shadowSprite.width = this.baseWidth;
        shadowSprite.height = (this.baseHeight * 30) / this.baseWidth;
        if (fighterModelType === 'brute') {
            // Brute shadow
            shadowSprite.position.set(0, -0.02 * this.baseHeight);
            shadowSprite.scale.set(0.72 * __classPrivateFieldGet(this, _FighterHolder_scale, "f"), 0.7 * __classPrivateFieldGet(this, _FighterHolder_scale, "f"));
        }
        else if (fighterModelType === 'bear') {
            // Bear shadow
            shadowSprite.scale.set(1.3 * __classPrivateFieldGet(this, _FighterHolder_scale, "f"), 1.1 * __classPrivateFieldGet(this, _FighterHolder_scale, "f"));
        }
        else {
            // Dog shadow
            shadowSprite.position.set(-0.2 * this.baseHeight, 0);
            shadowSprite.scale.set(0.7 * __classPrivateFieldGet(this, _FighterHolder_scale, "f"), 0.5 * __classPrivateFieldGet(this, _FighterHolder_scale, "f"));
        }
        // Blur shadow depending on it's size
        shadowSprite.filters = [new pixi_js.BlurFilter({ strength: this.baseWidth * 0.065 })];
        // Add shadowSprite to shadow container
        this.shadow.addChild(shadowSprite);
        this.shadow.alpha = 0;
        // The render container and shadow are siblings; insertion order must not
        // put the shadow over the fighter when Pixi sorts equal-depth children.
        this.shadow.zIndex = -1;
        // Add shadow Container to fightHolder
        this.container.addChild(this.shadow);
        const svgsToLoadByName = new Map();
        const wearHat = !!fighter.santaHat;
        const svgLoadKey = JSON.stringify([
            __classPrivateFieldGet(this, _FighterHolder_animationType, "f"), __classPrivateFieldGet(this, _FighterHolder_parts, "f"), __classPrivateFieldGet(this, _FighterHolder_scale, "f"), app.renderer.resolution ?? 1, wearHat,
        ]);
        const cachedSvgLoadEntries = __classPrivateFieldGet(_a, _a, "f", _FighterHolder_sharedSvgLoadEntries).get(svgLoadKey);
        __classPrivateFieldSet(this, _FighterHolder_animationSymbol, ANIMATIONS[__classPrivateFieldGet(this, _FighterHolder_animationType, "f")][this.animation], "f");
        __classPrivateFieldSet(this, _FighterHolder_frameCount, __classPrivateFieldGet(this, _FighterHolder_animationSymbol, "f")?.loopEnd !== undefined
            ? __classPrivateFieldGet(this, _FighterHolder_animationSymbol, "f").loopEnd + 1
            : __classPrivateFieldGet(this, _FighterHolder_animationSymbol, "f")?.frames?.length ?? 0, "f");
        // For each animation
        for (const animation of animationsByType) {
            if (!animation)
                continue;
            if (!cachedSvgLoadEntries) {
                for (const frame of animation.frames ?? []) {
                    __classPrivateFieldGet(this, _FighterHolder_collectSvgsToLoad, "f").call(this, svgsToLoadByName, animation.parts, frame, new pixi_js.Matrix(), app.renderer.resolution ?? 1);
                }
            }
        }
        // Color adjustment filters default to resolution 1, which would discard
        // texture detail on high-density displays after rasterization.
        for (const filter of this.container.filters ?? []) {
            filter.resolution = 'inherit';
        }
        // Load SVG textures
        if (wearHat && !cachedSvgLoadEntries) {
            const pixels = SCALE * __classPrivateFieldGet(this, _FighterHolder_scale, "f") * (app.renderer.resolution ?? 1);
            // Peak animated scale is below 0.5 for both pets (1.55 × 0.145 and 1.30 × 0.30).
            const density = fighter.model === 'dog' || fighter.model === 'bear' ? 0.5 : 1;
            svgsToLoadByName.set(symbolData_cjs.santaHat.name, {
                svg: symbolData_cjs.santaHat, renderScale: Math.max(1, Math.ceil(pixels * density)), minimumPixels: pixels,
            });
        }
        const svgLoadEntries = cachedSvgLoadEntries ?? [...svgsToLoadByName.values()];
        // Refresh insertion order to retain the 32 most recently used models.
        __classPrivateFieldGet(_a, _a, "f", _FighterHolder_sharedSvgLoadEntries).delete(svgLoadKey);
        __classPrivateFieldGet(_a, _a, "f", _FighterHolder_sharedSvgLoadEntries).set(svgLoadKey, svgLoadEntries);
        if (__classPrivateFieldGet(_a, _a, "f", _FighterHolder_sharedSvgLoadEntries).size > 32) {
            const oldestKey = __classPrivateFieldGet(_a, _a, "f", _FighterHolder_sharedSvgLoadEntries).keys().next().value;
            if (oldestKey !== undefined)
                __classPrivateFieldGet(_a, _a, "f", _FighterHolder_sharedSvgLoadEntries).delete(oldestKey);
        }
        this.ready = __classPrivateFieldGet(this, _FighterHolder_loadSvgs, "f").call(this, svgLoadEntries).then(() => {
            if (__classPrivateFieldGet(this, _FighterHolder_isDestroyed, "f") || this.container.destroyed) {
                return;
            }
            // Loaded event
            this.loaded = true;
            // Play animation (loop on frames with PIXI ticker)
            __classPrivateFieldSet(this, _FighterHolder_appTicker, app.ticker ?? null, "f");
            __classPrivateFieldSet(this, _FighterHolder_tickerHandler, () => {
                if (this.container.destroyed)
                    return;
                // Update zIndex if not airborn
                if (!__classPrivateFieldGet(this, _FighterHolder_isAirborn, "f")) {
                    this.container.zIndex = this.container.y;
                }
                // Do nothing if not playing
                if (!__classPrivateFieldGet(this, _FighterHolder_playing, "f")) {
                    return;
                }
                const tickRate = 1000 / (30 * this.speed.current);
                __classPrivateFieldSet(this, _FighterHolder_timer, __classPrivateFieldGet(this, _FighterHolder_timer, "f") + ((__classPrivateFieldGet(this, _FighterHolder_appTicker, "f")?.elapsedMS) ?? 0), "f");
                if (__classPrivateFieldGet(this, _FighterHolder_timer, "f") === 0 || __classPrivateFieldGet(this, _FighterHolder_timer, "f") >= tickRate) {
                    __classPrivateFieldSet(this, _FighterHolder_timer, __classPrivateFieldGet(this, _FighterHolder_timer, "f") % tickRate, "f");
                    const loopStart = LOOP_START[__classPrivateFieldGet(this, _FighterHolder_animationType, "f")][this.animation];
                    if (__classPrivateFieldGet(this, _FighterHolder_frame, "f") >= __classPrivateFieldGet(this, _FighterHolder_frameCount, "f") && loopStart !== null) {
                        __classPrivateFieldSet(this, _FighterHolder_frame, loopStart, "f");
                    }
                    __classPrivateFieldGet(this, _FighterHolder_prepareFrameRender, "f").call(this);
                    // Display frame
                    __classPrivateFieldSet(this, _FighterHolder_usedSvgs, {}, "f");
                    __classPrivateFieldSet(this, _FighterHolder_usedMaskSvgs, {}, "f");
                    __classPrivateFieldGet(this, _FighterHolder_displayFrame, "f").call(this, __classPrivateFieldGet(this, _FighterHolder_renderContainer, "f"), __classPrivateFieldGet(this, _FighterHolder_animationSymbol, "f"));
                    __classPrivateFieldSet(this, _FighterHolder_displayedFrame, __classPrivateFieldGet(this, _FighterHolder_frame, "f"), "f");
                    __classPrivateFieldSet(this, _FighterHolder_displayedWeapon, this.weapon, "f");
                    __classPrivateFieldSet(this, _FighterHolder_displayedShield, this.shield, "f");
                    const currentFrame = Math.floor(__classPrivateFieldGet(this, _FighterHolder_frame, "f"));
                    const frameChanged = currentFrame !== __classPrivateFieldGet(this, _FighterHolder_previousFrame, "f");
                    // Only trigger events when we've moved to a new frame
                    if (frameChanged) {
                        // :start event
                        if (currentFrame === 0) {
                            __classPrivateFieldGet(this, _FighterHolder_triggerEvents, "f").call(this, `${this.animation}:start`);
                        }
                        // :trashed event
                        if (this.animation === 'trash' && currentFrame === 3) {
                            __classPrivateFieldGet(this, _FighterHolder_triggerEvents, "f").call(this, `${this.animation}:trashed`);
                        }
                        // :hand-raised event (win animation is faster for female)
                        if (this.animation === 'win'
                            && currentFrame === (__classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'male' ? 52 : 27)) {
                            __classPrivateFieldGet(this, _FighterHolder_triggerEvents, "f").call(this, `${this.animation}:hand-raised`);
                        }
                        // :hit event
                        if (this.animation === 'fist' && currentFrame === 2) {
                            __classPrivateFieldGet(this, _FighterHolder_triggerEvents, "f").call(this, `${this.animation}:hit`);
                        }
                        else if (this.animation === 'estoc' && currentFrame === 4) {
                            __classPrivateFieldGet(this, _FighterHolder_triggerEvents, "f").call(this, `${this.animation}:hit`);
                        }
                        else if (this.animation === 'slash' && currentFrame === 5) {
                            __classPrivateFieldGet(this, _FighterHolder_triggerEvents, "f").call(this, `${this.animation}:hit`);
                        }
                        else if (this.animation === 'whip' && currentFrame === 4) {
                            __classPrivateFieldGet(this, _FighterHolder_triggerEvents, "f").call(this, `${this.animation}:hit`);
                        }
                        else if (this.animation === 'attack' && __classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'dog' && currentFrame === 2) {
                            __classPrivateFieldGet(this, _FighterHolder_triggerEvents, "f").call(this, `${this.animation}:hit`);
                        }
                        else if (this.animation === 'attack' && __classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'bear' && currentFrame === 4) {
                            __classPrivateFieldGet(this, _FighterHolder_triggerEvents, "f").call(this, `${this.animation}:hit`);
                        }
                        // :drop event
                        if (this.animation === 'death' && currentFrame === LOOP_START[__classPrivateFieldGet(this, _FighterHolder_animationType, "f")].death) {
                            __classPrivateFieldGet(this, _FighterHolder_triggerEvents, "f").call(this, `${this.animation}:drop`);
                        }
                        __classPrivateFieldSet(this, _FighterHolder_previousFrame, currentFrame, "f");
                    }
                    __classPrivateFieldSet(this, _FighterHolder_frame, __classPrivateFieldGet(this, _FighterHolder_frame, "f") + this.animationSpeed, "f");
                    // :end event
                    if ((__classPrivateFieldGet(this, _FighterHolder_frame, "f") >= __classPrivateFieldGet(this, _FighterHolder_frameCount, "f") || __classPrivateFieldGet(this, _FighterHolder_frame, "f") < 0)
                        && LOOP_START[__classPrivateFieldGet(this, _FighterHolder_animationType, "f")]?.[this.animation] === null) {
                        __classPrivateFieldSet(this, _FighterHolder_playing, false, "f");
                        __classPrivateFieldGet(this, _FighterHolder_triggerEvents, "f").call(this, `${this.animation}:${__classPrivateFieldGet(this, _FighterHolder_frame, "f") < 0 ? 'start' : 'end'}`);
                    }
                }
            }, "f");
            if (__classPrivateFieldGet(this, _FighterHolder_appTicker, "f")) {
                __classPrivateFieldGet(this, _FighterHolder_appTicker, "f").add(__classPrivateFieldGet(this, _FighterHolder_tickerHandler, "f"));
            }
        });
    }
    // Getter and setter for animationSpeed that accounts for scale
    get animationSpeed() {
        return __classPrivateFieldGet(this, _FighterHolder_baseAnimationSpeed, "f") / __classPrivateFieldGet(this, _FighterHolder_scale, "f");
    }
    set animationSpeed(value) {
        __classPrivateFieldSet(this, _FighterHolder_baseAnimationSpeed, value, "f");
    }
    get baseAnimationSpeed() {
        return __classPrivateFieldGet(this, _FighterHolder_baseAnimationSpeed, "f");
    }
    /** Recolor the displayed pose without loading textures or restarting playback. */
    setColors(colors) {
        Object.assign(__classPrivateFieldGet(this, _FighterHolder_colors, "f"), colors);
        const retainedColors = new Set(Object.values(__classPrivateFieldGet(this, _FighterHolder_colors, "f")));
        if (__classPrivateFieldGet(this, _FighterHolder_furColor, "f"))
            retainedColors.add(__classPrivateFieldGet(this, _FighterHolder_furColor, "f"));
        for (const [svg, variants] of __classPrivateFieldGet(this, _FighterHolder_coloredTextures, "f")) {
            for (const [color, entry] of variants) {
                if (!retainedColors.has(color)) {
                    __classPrivateFieldGet(this, _FighterHolder_instances, "m", _FighterHolder_releaseColoredTexture).call(this, entry);
                    variants.delete(color);
                }
            }
            if (!variants.size)
                __classPrivateFieldGet(this, _FighterHolder_coloredTextures, "f").delete(svg);
        }
        if (!this.loaded || __classPrivateFieldGet(this, _FighterHolder_isDestroyed, "f")) {
            return;
        }
        // The playback cursor points at the next pose. Repaint the displayed pose
        // temporarily, then restore that cursor so animation timing stays intact.
        const nextFrame = __classPrivateFieldGet(this, _FighterHolder_frame, "f");
        try {
            __classPrivateFieldSet(this, _FighterHolder_frame, __classPrivateFieldGet(this, _FighterHolder_displayedFrame, "f"), "f");
            __classPrivateFieldGet(this, _FighterHolder_prepareFrameRender, "f").call(this);
            __classPrivateFieldSet(this, _FighterHolder_usedSvgs, {}, "f");
            __classPrivateFieldSet(this, _FighterHolder_usedMaskSvgs, {}, "f");
            __classPrivateFieldGet(this, _FighterHolder_displayFrame, "f").call(this, __classPrivateFieldGet(this, _FighterHolder_renderContainer, "f"), __classPrivateFieldGet(this, _FighterHolder_animationSymbol, "f"));
        }
        finally {
            __classPrivateFieldSet(this, _FighterHolder_frame, nextFrame, "f");
        }
    }
    setAnimation(animation, frame = 0, seeking = false) {
        // Skip win animation for pets and bosses
        if (animation === 'win' && this.type !== 'brute')
            return;
        // Handle idle differently for monks
        const nextAnimation = animation === 'idle' ? this.idleAnimation : animation;
        this.seekPose.animation = nextAnimation;
        if (seeking)
            return;
        this.animation = nextAnimation;
        __classPrivateFieldSet(this, _FighterHolder_animationSymbol, ANIMATIONS[__classPrivateFieldGet(this, _FighterHolder_animationType, "f")][this.animation], "f");
        // Fight coordinates mark the ground. Pet artwork has a different local
        // origin: retain the ground offsets used before SWF regeneration, without
        // modifying generated symbols or moving the shadow/airborne origin.
        // The brute hurt clips also need their source controller (547/881) offset.
        const groundOffset = __classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'bear' ? -32.5
            : __classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'dog' ? -11.2
                : ((__classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'female' && this.animation === 'hit')
                    || (__classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'male' && this.animation === 'hit-0')) ? -20 : 0;
        __classPrivateFieldGet(this, _FighterHolder_renderContainer, "f").y = groundOffset * SCALE * __classPrivateFieldGet(this, _FighterHolder_scale, "f");
        // Reset frame
        __classPrivateFieldSet(this, _FighterHolder_frame, frame, "f");
        __classPrivateFieldSet(this, _FighterHolder_previousFrame, -1, "f");
        __classPrivateFieldSet(this, _FighterHolder_frameCount, __classPrivateFieldGet(this, _FighterHolder_animationSymbol, "f")?.loopEnd !== undefined
            ? __classPrivateFieldGet(this, _FighterHolder_animationSymbol, "f").loopEnd + 1
            : __classPrivateFieldGet(this, _FighterHolder_animationSymbol, "f")?.frames?.length ?? 0, "f");
        __classPrivateFieldSet(this, _FighterHolder_timer, 0, "f");
        __classPrivateFieldSet(this, _FighterHolder_playing, true, "f");
        // Display frame
        __classPrivateFieldSet(this, _FighterHolder_usedSvgs, {}, "f");
        __classPrivateFieldSet(this, _FighterHolder_usedMaskSvgs, {}, "f");
        __classPrivateFieldGet(this, _FighterHolder_prepareFrameRender, "f").call(this);
        __classPrivateFieldGet(this, _FighterHolder_displayFrame, "f").call(this, __classPrivateFieldGet(this, _FighterHolder_renderContainer, "f"), __classPrivateFieldGet(this, _FighterHolder_animationSymbol, "f"));
        __classPrivateFieldSet(this, _FighterHolder_displayedFrame, frame, "f");
        __classPrivateFieldSet(this, _FighterHolder_displayedWeapon, this.weapon, "f");
        __classPrivateFieldSet(this, _FighterHolder_displayedShield, this.shield, "f");
    }
    capturePlaybackFrame() {
        return {
            animation: this.animation,
            frame: __classPrivateFieldGet(this, _FighterHolder_displayedFrame, "f"),
            airborne: __classPrivateFieldGet(this, _FighterHolder_isAirborn, "f"),
        };
    }
    renderPlaybackFrame(playback) {
        __classPrivateFieldSet(this, _FighterHolder_isAirborn, playback.airborne, "f");
        if (this.animation !== playback.animation || __classPrivateFieldGet(this, _FighterHolder_displayedFrame, "f") !== playback.frame
            || __classPrivateFieldGet(this, _FighterHolder_displayedWeapon, "f") !== this.weapon || __classPrivateFieldGet(this, _FighterHolder_displayedShield, "f") !== this.shield) {
            this.setAnimation(playback.animation, playback.frame);
        }
        this.pause();
    }
}
_a = FighterHolder, _FighterHolder_animationType = new WeakMap(), _FighterHolder_colors = new WeakMap(), _FighterHolder_parts = new WeakMap(), _FighterHolder_colorOffset = new WeakMap(), _FighterHolder_furColor = new WeakMap(), _FighterHolder_renderContainer = new WeakMap(), _FighterHolder_animationSymbol = new WeakMap(), _FighterHolder_isAirborn = new WeakMap(), _FighterHolder_scale = new WeakMap(), _FighterHolder_playing = new WeakMap(), _FighterHolder_frame = new WeakMap(), _FighterHolder_displayedFrame = new WeakMap(), _FighterHolder_displayedWeapon = new WeakMap(), _FighterHolder_displayedShield = new WeakMap(), _FighterHolder_previousFrame = new WeakMap(), _FighterHolder_timer = new WeakMap(), _FighterHolder_baseAnimationSpeed = new WeakMap(), _FighterHolder_svgTexturesByLabel = new WeakMap(), _FighterHolder_svgDataByLabel = new WeakMap(), _FighterHolder_svgsByLabel = new WeakMap(), _FighterHolder_maskSvgsByLabel = new WeakMap(), _FighterHolder_containerPoolByParent = new WeakMap(), _FighterHolder_allPooledContainers = new WeakMap(), _FighterHolder_frameCount = new WeakMap(), _FighterHolder_usedSvgs = new WeakMap(), _FighterHolder_usedMaskSvgs = new WeakMap(), _FighterHolder_furLayers = new WeakMap(), _FighterHolder_placementFilters = new WeakMap(), _FighterHolder_renderer = new WeakMap(), _FighterHolder_coloredTextures = new WeakMap(), _FighterHolder_placementMatrix = new WeakMap(), _FighterHolder_tickerHandler = new WeakMap(), _FighterHolder_appTicker = new WeakMap(), _FighterHolder_isDestroyed = new WeakMap(), _FighterHolder_triggerEvents = new WeakMap(), _FighterHolder_collectSvgsToLoad = new WeakMap(), _FighterHolder_loadSvgs = new WeakMap(), _FighterHolder_prepareFrameRender = new WeakMap(), _FighterHolder_acquireContainer = new WeakMap(), _FighterHolder_acquireSvgSprite = new WeakMap(), _FighterHolder_acquireMaskSvgSprite = new WeakMap(), _FighterHolder_displayFrame = new WeakMap(), _FighterHolder_instances = new WeakSet(), _FighterHolder_dressPetHead = function _FighterHolder_dressPetHead(head, texture) {
    const fit = PET_HATS.get(head.label);
    if (!fit)
        return;
    const size = SCALE * __classPrivateFieldGet(this, _FighterHolder_scale, "f");
    const hat = head.addChild(new pixi_js.Sprite(texture));
    hat.label = symbolData_cjs.santaHat.name;
    hat.zIndex = 2;
    hat.pivot.set(41 + symbolData_cjs.santaHat.offset.x, 38 + symbolData_cjs.santaHat.offset.y);
    hat.scale.set(fit.sx * size, fit.sy * size);
    hat.position.set(fit.x * size, fit.y * size);
    if (__classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'dog' && !__classPrivateFieldGet(this, _FighterHolder_furColor, "f")) {
        // Keep dog and panther color transforms off the red and white artwork.
        __classPrivateFieldSet(this, _FighterHolder_furLayers, __classPrivateFieldGet(this, _FighterHolder_furLayers, "f") ?? new WeakMap(), "f");
        __classPrivateFieldGet(this, _FighterHolder_furLayers, "f").set(head, head.addChild(new pixi_js.Container()));
    }
}, _FighterHolder_dressHead = function _FighterHolder_dressHead(head, texture, gender) {
    // Both p3 timelines share the same skull. Map the brim to (-31, -4)
    // through (31, -2) before the animated parent rotates or mirrors it.
    const size = SCALE * __classPrivateFieldGet(this, _FighterHolder_scale, "f");
    const x = -41;
    const y = -42;
    const hat = head.addChild(new pixi_js.Sprite(texture));
    hat.label = symbolData_cjs.santaHat.name;
    hat.zIndex = 1;
    hat.scale.set(size);
    hat.position.set((x - symbolData_cjs.santaHat.offset.x) * size, (y - symbolData_cjs.santaHat.offset.y) * size);
    // Enclose every hairstyle in hat units, including spikes outside the SVG.
    const points = symbolData_cjs.santaHatMask({ minX: -64, minY: -64, maxX: 160, maxY: 160 }, gender);
    const mask = head.addChild(new pixi_js.Graphics().poly(points).fill(0xffffff));
    mask.scale.set(size);
    mask.position.set(x * size, y * size);
    // A permanent wrapper keeps the clip independent of transient Flash masks.
    const clipped = head.addChild(new pixi_js.Container());
    clipped.mask = mask;
    return clipped;
}, _FighterHolder_selectPartFrame = function _FighterHolder_selectPartFrame(symbol, value) {
    const count = symbol.frames?.length ?? 0;
    if (!Number.isInteger(value) || value < 0) {
        throw new Error(`Invalid body selector ${value} for ${symbol.name}`);
    }
    return count > 0 ? value % count : 0;
}, _FighterHolder_applyPlacementFilters = function _FighterHolder_applyPlacementFilters(container, planned) {
    const placement = planned.placement;
    const color = placement.colorIdx
        ? __classPrivateFieldGet(this, _FighterHolder_colors, "f")[placement.colorIdx.substring(1)]
        : undefined;
    if (placement.colorIdx && !color)
        throw new Error(`Color ${placement.colorIdx} not found`);
    const key = planned.filterKey;
    let cached = __classPrivateFieldGet(this, _FighterHolder_placementFilters, "f").get(container);
    if (!cached || cached.key !== key || cached.color !== color) {
        // These filters belong to this pooled placement, not to a shared texture.
        for (const filter of cached?.filters ?? [])
            filter.destroy();
        const effective = __classPrivateFieldGet(this, _FighterHolder_colorOffset, "f") && placement.colorTransform
            ? { ...placement, colorTransform: {
                    ...placement.colorTransform,
                    add: [__classPrivateFieldGet(this, _FighterHolder_colorOffset, "f").r, __classPrivateFieldGet(this, _FighterHolder_colorOffset, "f").g, __classPrivateFieldGet(this, _FighterHolder_colorOffset, "f").b, 0],
                } }
            : placement;
        cached = { key, color, filters: createPlacementFilters(effective, color, __classPrivateFieldGet(this, _FighterHolder_scale, "f")) };
        __classPrivateFieldGet(this, _FighterHolder_placementFilters, "f").set(container, cached);
    }
    if (container.filters?.[0] !== cached.filters[0]
        || (container.filters?.length ?? 0) !== cached.filters.length) {
        container.filters = cached.filters.length ? cached.filters : null;
    }
}, _FighterHolder_getColoredTexture = function _FighterHolder_getColoredTexture(svg, color, fur = false) {
    const base = __classPrivateFieldGet(this, _FighterHolder_svgTexturesByLabel, "f").get(svg.name);
    if (!base)
        throw new Error(`Texture ${svg.name} not found`);
    if (!fur && (color === '#ffffff' || color === '#FFFFFF'))
        return base;
    let variants = __classPrivateFieldGet(this, _FighterHolder_coloredTextures, "f").get(svg);
    const cached = variants?.get(color);
    if (cached)
        return cached.texture;
    let shared = __classPrivateFieldGet(_a, _a, "f", _FighterHolder_sharedColoredTextures).get(__classPrivateFieldGet(this, _FighterHolder_renderer, "f"));
    if (!shared) {
        shared = new Map();
        __classPrivateFieldGet(_a, _a, "f", _FighterHolder_sharedColoredTextures).set(__classPrivateFieldGet(this, _FighterHolder_renderer, "f"), shared);
    }
    // Distinct stroke minima can share a resolution bucket but not colored pixels.
    const key = `${svg.name}|${base.uid}|${color}`;
    const existing = shared.get(key);
    if (existing) {
        existing.references++;
        if (!variants) {
            variants = new Map();
            __classPrivateFieldGet(this, _FighterHolder_coloredTextures, "f").set(svg, variants);
        }
        variants.set(color, existing);
        return existing.texture;
    }
    const sprite = new pixi_js.Sprite(base);
    sprite.label = svg.name;
    const filters = fur
        ? [createFurFilter(color, __classPrivateFieldGet(this, _FighterHolder_animationType, "f") === 'bear')]
        : createPlacementFilters({ name: svg.name }, color);
    sprite.filters = filters;
    try {
        // Round the empty padding outward: fractional bounds must not crop artwork.
        const texture = __classPrivateFieldGet(this, _FighterHolder_renderer, "f").generateTexture({
            target: sprite,
            frame: new pixi_js.Rectangle(0, 0, Math.ceil(base.width), Math.ceil(base.height)),
            resolution: base.source.resolution,
            clearColor: [0, 0, 0, 0],
        });
        if (!variants) {
            variants = new Map();
            __classPrivateFieldGet(this, _FighterHolder_coloredTextures, "f").set(svg, variants);
        }
        const entry = { texture, owned: texture !== base, references: 1, key, cache: shared };
        shared.set(key, entry);
        variants.set(color, entry);
        return texture;
    }
    finally {
        sprite.destroy({ texture: false });
        for (const filter of filters)
            filter.destroy();
    }
}, _FighterHolder_releaseColoredTexture = function _FighterHolder_releaseColoredTexture(entry) {
    entry.references--;
    if (entry.references === 0) {
        entry.cache.delete(entry.key);
        if (entry.owned)
            entry.texture.destroy(true);
    }
};
// Shared across all FighterHolder instances to avoid reloading/reparsing the same SVG
// textures for each dojo pupil.
_FighterHolder_sharedSvgTextureCache = { value: new Map() };
// Reuse animation traversal for matching models. Bound this independently of
// textures so browsing many different brute appearances cannot grow it forever.
_FighterHolder_sharedSvgLoadEntries = { value: new Map() };
// Render textures belong to one renderer/context. Share matching variants
// only within that context, and keep them only while a fighter borrows them.
_FighterHolder_sharedColoredTextures = { value: new WeakMap() };

exports.Symbol1 = symbolData_cjs.Symbol1;
exports.Symbol10 = symbolData_cjs.Symbol10;
exports.Symbol100 = symbolData_cjs.Symbol100;
exports.Symbol101 = symbolData_cjs.Symbol101;
exports.Symbol102 = symbolData_cjs.Symbol102;
exports.Symbol103 = symbolData_cjs.Symbol103;
exports.Symbol104 = symbolData_cjs.Symbol104;
exports.Symbol105 = symbolData_cjs.Symbol105;
exports.Symbol106 = symbolData_cjs.Symbol106;
exports.Symbol107 = symbolData_cjs.Symbol107;
exports.Symbol108 = symbolData_cjs.Symbol108;
exports.Symbol109 = symbolData_cjs.Symbol109;
exports.Symbol11 = symbolData_cjs.Symbol11;
exports.Symbol110 = symbolData_cjs.Symbol110;
exports.Symbol111 = symbolData_cjs.Symbol111;
exports.Symbol112 = symbolData_cjs.Symbol112;
exports.Symbol113 = symbolData_cjs.Symbol113;
exports.Symbol114 = symbolData_cjs.Symbol114;
exports.Symbol115 = symbolData_cjs.Symbol115;
exports.Symbol116 = symbolData_cjs.Symbol116;
exports.Symbol117 = symbolData_cjs.Symbol117;
exports.Symbol118 = symbolData_cjs.Symbol118;
exports.Symbol119 = symbolData_cjs.Symbol119;
exports.Symbol12 = symbolData_cjs.Symbol12;
exports.Symbol120 = symbolData_cjs.Symbol120;
exports.Symbol121 = symbolData_cjs.Symbol121;
exports.Symbol122 = symbolData_cjs.Symbol122;
exports.Symbol123 = symbolData_cjs.Symbol123;
exports.Symbol124 = symbolData_cjs.Symbol124;
exports.Symbol125 = symbolData_cjs.Symbol125;
exports.Symbol126 = symbolData_cjs.Symbol126;
exports.Symbol127 = symbolData_cjs.Symbol127;
exports.Symbol128 = symbolData_cjs.Symbol128;
exports.Symbol129 = symbolData_cjs.Symbol129;
exports.Symbol13 = symbolData_cjs.Symbol13;
exports.Symbol130 = symbolData_cjs.Symbol130;
exports.Symbol131 = symbolData_cjs.Symbol131;
exports.Symbol132 = symbolData_cjs.Symbol132;
exports.Symbol133 = symbolData_cjs.Symbol133;
exports.Symbol134 = symbolData_cjs.Symbol134;
exports.Symbol135 = symbolData_cjs.Symbol135;
exports.Symbol136 = symbolData_cjs.Symbol136;
exports.Symbol137 = symbolData_cjs.Symbol137;
exports.Symbol138 = symbolData_cjs.Symbol138;
exports.Symbol139 = symbolData_cjs.Symbol139;
exports.Symbol14 = symbolData_cjs.Symbol14;
exports.Symbol140 = symbolData_cjs.Symbol140;
exports.Symbol141 = symbolData_cjs.Symbol141;
exports.Symbol142 = symbolData_cjs.Symbol142;
exports.Symbol143 = symbolData_cjs.Symbol143;
exports.Symbol144 = symbolData_cjs.Symbol144;
exports.Symbol145 = symbolData_cjs.Symbol145;
exports.Symbol146 = symbolData_cjs.Symbol146;
exports.Symbol147 = symbolData_cjs.Symbol147;
exports.Symbol148 = symbolData_cjs.Symbol148;
exports.Symbol149 = symbolData_cjs.Symbol149;
exports.Symbol15 = symbolData_cjs.Symbol15;
exports.Symbol150 = symbolData_cjs.Symbol150;
exports.Symbol151 = symbolData_cjs.Symbol151;
exports.Symbol152 = symbolData_cjs.Symbol152;
exports.Symbol153 = symbolData_cjs.Symbol153;
exports.Symbol154 = symbolData_cjs.Symbol154;
exports.Symbol155 = symbolData_cjs.Symbol155;
exports.Symbol156 = symbolData_cjs.Symbol156;
exports.Symbol157 = symbolData_cjs.Symbol157;
exports.Symbol158 = symbolData_cjs.Symbol158;
exports.Symbol159 = symbolData_cjs.Symbol159;
exports.Symbol16 = symbolData_cjs.Symbol16;
exports.Symbol160 = symbolData_cjs.Symbol160;
exports.Symbol161 = symbolData_cjs.Symbol161;
exports.Symbol162 = symbolData_cjs.Symbol162;
exports.Symbol163 = symbolData_cjs.Symbol163;
exports.Symbol164 = symbolData_cjs.Symbol164;
exports.Symbol165 = symbolData_cjs.Symbol165;
exports.Symbol166 = symbolData_cjs.Symbol166;
exports.Symbol167 = symbolData_cjs.Symbol167;
exports.Symbol168 = symbolData_cjs.Symbol168;
exports.Symbol169 = symbolData_cjs.Symbol169;
exports.Symbol17 = symbolData_cjs.Symbol17;
exports.Symbol170 = symbolData_cjs.Symbol170;
exports.Symbol171 = symbolData_cjs.Symbol171;
exports.Symbol172 = symbolData_cjs.Symbol172;
exports.Symbol173 = symbolData_cjs.Symbol173;
exports.Symbol174 = symbolData_cjs.Symbol174;
exports.Symbol175 = symbolData_cjs.Symbol175;
exports.Symbol176 = symbolData_cjs.Symbol176;
exports.Symbol177 = symbolData_cjs.Symbol177;
exports.Symbol178 = symbolData_cjs.Symbol178;
exports.Symbol179 = symbolData_cjs.Symbol179;
exports.Symbol18 = symbolData_cjs.Symbol18;
exports.Symbol180 = symbolData_cjs.Symbol180;
exports.Symbol181 = symbolData_cjs.Symbol181;
exports.Symbol182 = symbolData_cjs.Symbol182;
exports.Symbol183 = symbolData_cjs.Symbol183;
exports.Symbol184 = symbolData_cjs.Symbol184;
exports.Symbol185 = symbolData_cjs.Symbol185;
exports.Symbol186 = symbolData_cjs.Symbol186;
exports.Symbol187 = symbolData_cjs.Symbol187;
exports.Symbol188 = symbolData_cjs.Symbol188;
exports.Symbol189 = symbolData_cjs.Symbol189;
exports.Symbol19 = symbolData_cjs.Symbol19;
exports.Symbol190 = symbolData_cjs.Symbol190;
exports.Symbol191 = symbolData_cjs.Symbol191;
exports.Symbol192 = symbolData_cjs.Symbol192;
exports.Symbol193 = symbolData_cjs.Symbol193;
exports.Symbol194 = symbolData_cjs.Symbol194;
exports.Symbol195 = symbolData_cjs.Symbol195;
exports.Symbol196 = symbolData_cjs.Symbol196;
exports.Symbol197 = symbolData_cjs.Symbol197;
exports.Symbol198 = symbolData_cjs.Symbol198;
exports.Symbol199 = symbolData_cjs.Symbol199;
exports.Symbol2 = symbolData_cjs.Symbol2;
exports.Symbol20 = symbolData_cjs.Symbol20;
exports.Symbol200 = symbolData_cjs.Symbol200;
exports.Symbol201 = symbolData_cjs.Symbol201;
exports.Symbol202 = symbolData_cjs.Symbol202;
exports.Symbol203 = symbolData_cjs.Symbol203;
exports.Symbol204 = symbolData_cjs.Symbol204;
exports.Symbol205 = symbolData_cjs.Symbol205;
exports.Symbol206 = symbolData_cjs.Symbol206;
exports.Symbol207 = symbolData_cjs.Symbol207;
exports.Symbol208 = symbolData_cjs.Symbol208;
exports.Symbol209 = symbolData_cjs.Symbol209;
exports.Symbol21 = symbolData_cjs.Symbol21;
exports.Symbol210 = symbolData_cjs.Symbol210;
exports.Symbol211 = symbolData_cjs.Symbol211;
exports.Symbol212 = symbolData_cjs.Symbol212;
exports.Symbol213 = symbolData_cjs.Symbol213;
exports.Symbol214 = symbolData_cjs.Symbol214;
exports.Symbol215 = symbolData_cjs.Symbol215;
exports.Symbol216 = symbolData_cjs.Symbol216;
exports.Symbol217 = symbolData_cjs.Symbol217;
exports.Symbol218 = symbolData_cjs.Symbol218;
exports.Symbol219 = symbolData_cjs.Symbol219;
exports.Symbol22 = symbolData_cjs.Symbol22;
exports.Symbol220 = symbolData_cjs.Symbol220;
exports.Symbol221 = symbolData_cjs.Symbol221;
exports.Symbol222 = symbolData_cjs.Symbol222;
exports.Symbol223 = symbolData_cjs.Symbol223;
exports.Symbol224 = symbolData_cjs.Symbol224;
exports.Symbol225 = symbolData_cjs.Symbol225;
exports.Symbol226 = symbolData_cjs.Symbol226;
exports.Symbol227 = symbolData_cjs.Symbol227;
exports.Symbol228 = symbolData_cjs.Symbol228;
exports.Symbol229 = symbolData_cjs.Symbol229;
exports.Symbol23 = symbolData_cjs.Symbol23;
exports.Symbol230 = symbolData_cjs.Symbol230;
exports.Symbol231 = symbolData_cjs.Symbol231;
exports.Symbol232 = symbolData_cjs.Symbol232;
exports.Symbol233 = symbolData_cjs.Symbol233;
exports.Symbol234 = symbolData_cjs.Symbol234;
exports.Symbol235 = symbolData_cjs.Symbol235;
exports.Symbol236 = symbolData_cjs.Symbol236;
exports.Symbol237 = symbolData_cjs.Symbol237;
exports.Symbol238 = symbolData_cjs.Symbol238;
exports.Symbol239 = symbolData_cjs.Symbol239;
exports.Symbol24 = symbolData_cjs.Symbol24;
exports.Symbol240 = symbolData_cjs.Symbol240;
exports.Symbol241 = symbolData_cjs.Symbol241;
exports.Symbol242 = symbolData_cjs.Symbol242;
exports.Symbol243 = symbolData_cjs.Symbol243;
exports.Symbol244 = symbolData_cjs.Symbol244;
exports.Symbol245 = symbolData_cjs.Symbol245;
exports.Symbol246 = symbolData_cjs.Symbol246;
exports.Symbol247 = symbolData_cjs.Symbol247;
exports.Symbol248 = symbolData_cjs.Symbol248;
exports.Symbol249 = symbolData_cjs.Symbol249;
exports.Symbol25 = symbolData_cjs.Symbol25;
exports.Symbol250 = symbolData_cjs.Symbol250;
exports.Symbol251 = symbolData_cjs.Symbol251;
exports.Symbol252 = symbolData_cjs.Symbol252;
exports.Symbol253 = symbolData_cjs.Symbol253;
exports.Symbol254 = symbolData_cjs.Symbol254;
exports.Symbol255 = symbolData_cjs.Symbol255;
exports.Symbol256 = symbolData_cjs.Symbol256;
exports.Symbol257 = symbolData_cjs.Symbol257;
exports.Symbol258 = symbolData_cjs.Symbol258;
exports.Symbol259 = symbolData_cjs.Symbol259;
exports.Symbol26 = symbolData_cjs.Symbol26;
exports.Symbol260 = symbolData_cjs.Symbol260;
exports.Symbol261 = symbolData_cjs.Symbol261;
exports.Symbol262 = symbolData_cjs.Symbol262;
exports.Symbol263 = symbolData_cjs.Symbol263;
exports.Symbol264 = symbolData_cjs.Symbol264;
exports.Symbol265 = symbolData_cjs.Symbol265;
exports.Symbol266 = symbolData_cjs.Symbol266;
exports.Symbol267 = symbolData_cjs.Symbol267;
exports.Symbol268 = symbolData_cjs.Symbol268;
exports.Symbol269 = symbolData_cjs.Symbol269;
exports.Symbol27 = symbolData_cjs.Symbol27;
exports.Symbol270 = symbolData_cjs.Symbol270;
exports.Symbol271 = symbolData_cjs.Symbol271;
exports.Symbol272 = symbolData_cjs.Symbol272;
exports.Symbol273 = symbolData_cjs.Symbol273;
exports.Symbol274 = symbolData_cjs.Symbol274;
exports.Symbol275 = symbolData_cjs.Symbol275;
exports.Symbol276 = symbolData_cjs.Symbol276;
exports.Symbol277 = symbolData_cjs.Symbol277;
exports.Symbol278 = symbolData_cjs.Symbol278;
exports.Symbol279 = symbolData_cjs.Symbol279;
exports.Symbol28 = symbolData_cjs.Symbol28;
exports.Symbol280 = symbolData_cjs.Symbol280;
exports.Symbol281 = symbolData_cjs.Symbol281;
exports.Symbol282 = symbolData_cjs.Symbol282;
exports.Symbol283 = symbolData_cjs.Symbol283;
exports.Symbol284 = symbolData_cjs.Symbol284;
exports.Symbol285 = symbolData_cjs.Symbol285;
exports.Symbol286 = symbolData_cjs.Symbol286;
exports.Symbol287 = symbolData_cjs.Symbol287;
exports.Symbol288 = symbolData_cjs.Symbol288;
exports.Symbol289 = symbolData_cjs.Symbol289;
exports.Symbol29 = symbolData_cjs.Symbol29;
exports.Symbol290 = symbolData_cjs.Symbol290;
exports.Symbol291 = symbolData_cjs.Symbol291;
exports.Symbol292 = symbolData_cjs.Symbol292;
exports.Symbol293 = symbolData_cjs.Symbol293;
exports.Symbol294 = symbolData_cjs.Symbol294;
exports.Symbol295 = symbolData_cjs.Symbol295;
exports.Symbol296 = symbolData_cjs.Symbol296;
exports.Symbol297 = symbolData_cjs.Symbol297;
exports.Symbol298 = symbolData_cjs.Symbol298;
exports.Symbol299 = symbolData_cjs.Symbol299;
exports.Symbol3 = symbolData_cjs.Symbol3;
exports.Symbol30 = symbolData_cjs.Symbol30;
exports.Symbol300 = symbolData_cjs.Symbol300;
exports.Symbol301 = symbolData_cjs.Symbol301;
exports.Symbol302 = symbolData_cjs.Symbol302;
exports.Symbol303 = symbolData_cjs.Symbol303;
exports.Symbol304 = symbolData_cjs.Symbol304;
exports.Symbol305 = symbolData_cjs.Symbol305;
exports.Symbol306 = symbolData_cjs.Symbol306;
exports.Symbol307 = symbolData_cjs.Symbol307;
exports.Symbol308 = symbolData_cjs.Symbol308;
exports.Symbol309 = symbolData_cjs.Symbol309;
exports.Symbol31 = symbolData_cjs.Symbol31;
exports.Symbol310 = symbolData_cjs.Symbol310;
exports.Symbol311 = symbolData_cjs.Symbol311;
exports.Symbol312 = symbolData_cjs.Symbol312;
exports.Symbol313 = symbolData_cjs.Symbol313;
exports.Symbol314 = symbolData_cjs.Symbol314;
exports.Symbol315 = symbolData_cjs.Symbol315;
exports.Symbol316 = symbolData_cjs.Symbol316;
exports.Symbol317 = symbolData_cjs.Symbol317;
exports.Symbol318 = symbolData_cjs.Symbol318;
exports.Symbol319 = symbolData_cjs.Symbol319;
exports.Symbol32 = symbolData_cjs.Symbol32;
exports.Symbol320 = symbolData_cjs.Symbol320;
exports.Symbol321 = symbolData_cjs.Symbol321;
exports.Symbol322 = symbolData_cjs.Symbol322;
exports.Symbol323 = symbolData_cjs.Symbol323;
exports.Symbol324 = symbolData_cjs.Symbol324;
exports.Symbol325 = symbolData_cjs.Symbol325;
exports.Symbol326 = symbolData_cjs.Symbol326;
exports.Symbol327 = symbolData_cjs.Symbol327;
exports.Symbol328 = symbolData_cjs.Symbol328;
exports.Symbol329 = symbolData_cjs.Symbol329;
exports.Symbol33 = symbolData_cjs.Symbol33;
exports.Symbol330 = symbolData_cjs.Symbol330;
exports.Symbol331 = symbolData_cjs.Symbol331;
exports.Symbol332 = symbolData_cjs.Symbol332;
exports.Symbol333 = symbolData_cjs.Symbol333;
exports.Symbol334 = symbolData_cjs.Symbol334;
exports.Symbol335 = symbolData_cjs.Symbol335;
exports.Symbol336 = symbolData_cjs.Symbol336;
exports.Symbol337 = symbolData_cjs.Symbol337;
exports.Symbol338 = symbolData_cjs.Symbol338;
exports.Symbol339 = symbolData_cjs.Symbol339;
exports.Symbol34 = symbolData_cjs.Symbol34;
exports.Symbol340 = symbolData_cjs.Symbol340;
exports.Symbol341 = symbolData_cjs.Symbol341;
exports.Symbol342 = symbolData_cjs.Symbol342;
exports.Symbol343 = symbolData_cjs.Symbol343;
exports.Symbol344 = symbolData_cjs.Symbol344;
exports.Symbol345 = symbolData_cjs.Symbol345;
exports.Symbol346 = symbolData_cjs.Symbol346;
exports.Symbol347 = symbolData_cjs.Symbol347;
exports.Symbol348 = symbolData_cjs.Symbol348;
exports.Symbol349 = symbolData_cjs.Symbol349;
exports.Symbol35 = symbolData_cjs.Symbol35;
exports.Symbol350 = symbolData_cjs.Symbol350;
exports.Symbol351 = symbolData_cjs.Symbol351;
exports.Symbol352 = symbolData_cjs.Symbol352;
exports.Symbol353 = symbolData_cjs.Symbol353;
exports.Symbol354 = symbolData_cjs.Symbol354;
exports.Symbol355 = symbolData_cjs.Symbol355;
exports.Symbol356 = symbolData_cjs.Symbol356;
exports.Symbol357 = symbolData_cjs.Symbol357;
exports.Symbol358 = symbolData_cjs.Symbol358;
exports.Symbol359 = symbolData_cjs.Symbol359;
exports.Symbol36 = symbolData_cjs.Symbol36;
exports.Symbol360 = symbolData_cjs.Symbol360;
exports.Symbol361 = symbolData_cjs.Symbol361;
exports.Symbol362 = symbolData_cjs.Symbol362;
exports.Symbol363 = symbolData_cjs.Symbol363;
exports.Symbol364 = symbolData_cjs.Symbol364;
exports.Symbol365 = symbolData_cjs.Symbol365;
exports.Symbol366 = symbolData_cjs.Symbol366;
exports.Symbol367 = symbolData_cjs.Symbol367;
exports.Symbol368 = symbolData_cjs.Symbol368;
exports.Symbol369 = symbolData_cjs.Symbol369;
exports.Symbol37 = symbolData_cjs.Symbol37;
exports.Symbol370 = symbolData_cjs.Symbol370;
exports.Symbol371 = symbolData_cjs.Symbol371;
exports.Symbol372 = symbolData_cjs.Symbol372;
exports.Symbol373 = symbolData_cjs.Symbol373;
exports.Symbol374 = symbolData_cjs.Symbol374;
exports.Symbol375 = symbolData_cjs.Symbol375;
exports.Symbol376 = symbolData_cjs.Symbol376;
exports.Symbol377 = symbolData_cjs.Symbol377;
exports.Symbol378 = symbolData_cjs.Symbol378;
exports.Symbol379 = symbolData_cjs.Symbol379;
exports.Symbol38 = symbolData_cjs.Symbol38;
exports.Symbol380 = symbolData_cjs.Symbol380;
exports.Symbol381 = symbolData_cjs.Symbol381;
exports.Symbol382 = symbolData_cjs.Symbol382;
exports.Symbol383 = symbolData_cjs.Symbol383;
exports.Symbol384 = symbolData_cjs.Symbol384;
exports.Symbol385 = symbolData_cjs.Symbol385;
exports.Symbol386 = symbolData_cjs.Symbol386;
exports.Symbol387 = symbolData_cjs.Symbol387;
exports.Symbol388 = symbolData_cjs.Symbol388;
exports.Symbol389 = symbolData_cjs.Symbol389;
exports.Symbol39 = symbolData_cjs.Symbol39;
exports.Symbol390 = symbolData_cjs.Symbol390;
exports.Symbol391 = symbolData_cjs.Symbol391;
exports.Symbol392 = symbolData_cjs.Symbol392;
exports.Symbol393 = symbolData_cjs.Symbol393;
exports.Symbol394 = symbolData_cjs.Symbol394;
exports.Symbol395 = symbolData_cjs.Symbol395;
exports.Symbol396 = symbolData_cjs.Symbol396;
exports.Symbol397 = symbolData_cjs.Symbol397;
exports.Symbol398 = symbolData_cjs.Symbol398;
exports.Symbol399 = symbolData_cjs.Symbol399;
exports.Symbol4 = symbolData_cjs.Symbol4;
exports.Symbol40 = symbolData_cjs.Symbol40;
exports.Symbol400 = symbolData_cjs.Symbol400;
exports.Symbol401 = symbolData_cjs.Symbol401;
exports.Symbol402 = symbolData_cjs.Symbol402;
exports.Symbol403 = symbolData_cjs.Symbol403;
exports.Symbol404 = symbolData_cjs.Symbol404;
exports.Symbol405 = symbolData_cjs.Symbol405;
exports.Symbol406 = symbolData_cjs.Symbol406;
exports.Symbol407 = symbolData_cjs.Symbol407;
exports.Symbol408 = symbolData_cjs.Symbol408;
exports.Symbol409 = symbolData_cjs.Symbol409;
exports.Symbol41 = symbolData_cjs.Symbol41;
exports.Symbol410 = symbolData_cjs.Symbol410;
exports.Symbol411 = symbolData_cjs.Symbol411;
exports.Symbol412 = symbolData_cjs.Symbol412;
exports.Symbol413 = symbolData_cjs.Symbol413;
exports.Symbol414 = symbolData_cjs.Symbol414;
exports.Symbol415 = symbolData_cjs.Symbol415;
exports.Symbol416 = symbolData_cjs.Symbol416;
exports.Symbol417 = symbolData_cjs.Symbol417;
exports.Symbol418 = symbolData_cjs.Symbol418;
exports.Symbol419 = symbolData_cjs.Symbol419;
exports.Symbol42 = symbolData_cjs.Symbol42;
exports.Symbol420 = symbolData_cjs.Symbol420;
exports.Symbol421 = symbolData_cjs.Symbol421;
exports.Symbol422 = symbolData_cjs.Symbol422;
exports.Symbol423 = symbolData_cjs.Symbol423;
exports.Symbol424 = symbolData_cjs.Symbol424;
exports.Symbol425 = symbolData_cjs.Symbol425;
exports.Symbol426 = symbolData_cjs.Symbol426;
exports.Symbol427 = symbolData_cjs.Symbol427;
exports.Symbol428 = symbolData_cjs.Symbol428;
exports.Symbol429 = symbolData_cjs.Symbol429;
exports.Symbol43 = symbolData_cjs.Symbol43;
exports.Symbol430 = symbolData_cjs.Symbol430;
exports.Symbol431 = symbolData_cjs.Symbol431;
exports.Symbol432 = symbolData_cjs.Symbol432;
exports.Symbol433 = symbolData_cjs.Symbol433;
exports.Symbol434 = symbolData_cjs.Symbol434;
exports.Symbol435 = symbolData_cjs.Symbol435;
exports.Symbol436 = symbolData_cjs.Symbol436;
exports.Symbol437 = symbolData_cjs.Symbol437;
exports.Symbol438 = symbolData_cjs.Symbol438;
exports.Symbol439 = symbolData_cjs.Symbol439;
exports.Symbol44 = symbolData_cjs.Symbol44;
exports.Symbol440 = symbolData_cjs.Symbol440;
exports.Symbol441 = symbolData_cjs.Symbol441;
exports.Symbol442 = symbolData_cjs.Symbol442;
exports.Symbol443 = symbolData_cjs.Symbol443;
exports.Symbol444 = symbolData_cjs.Symbol444;
exports.Symbol445 = symbolData_cjs.Symbol445;
exports.Symbol446 = symbolData_cjs.Symbol446;
exports.Symbol447 = symbolData_cjs.Symbol447;
exports.Symbol448 = symbolData_cjs.Symbol448;
exports.Symbol449 = symbolData_cjs.Symbol449;
exports.Symbol45 = symbolData_cjs.Symbol45;
exports.Symbol450 = symbolData_cjs.Symbol450;
exports.Symbol451 = symbolData_cjs.Symbol451;
exports.Symbol452 = symbolData_cjs.Symbol452;
exports.Symbol453 = symbolData_cjs.Symbol453;
exports.Symbol454 = symbolData_cjs.Symbol454;
exports.Symbol455 = symbolData_cjs.Symbol455;
exports.Symbol456 = symbolData_cjs.Symbol456;
exports.Symbol457 = symbolData_cjs.Symbol457;
exports.Symbol458 = symbolData_cjs.Symbol458;
exports.Symbol459 = symbolData_cjs.Symbol459;
exports.Symbol46 = symbolData_cjs.Symbol46;
exports.Symbol460 = symbolData_cjs.Symbol460;
exports.Symbol461 = symbolData_cjs.Symbol461;
exports.Symbol462 = symbolData_cjs.Symbol462;
exports.Symbol463 = symbolData_cjs.Symbol463;
exports.Symbol464 = symbolData_cjs.Symbol464;
exports.Symbol465 = symbolData_cjs.Symbol465;
exports.Symbol466 = symbolData_cjs.Symbol466;
exports.Symbol467 = symbolData_cjs.Symbol467;
exports.Symbol468 = symbolData_cjs.Symbol468;
exports.Symbol469 = symbolData_cjs.Symbol469;
exports.Symbol47 = symbolData_cjs.Symbol47;
exports.Symbol470 = symbolData_cjs.Symbol470;
exports.Symbol471 = symbolData_cjs.Symbol471;
exports.Symbol472 = symbolData_cjs.Symbol472;
exports.Symbol473 = symbolData_cjs.Symbol473;
exports.Symbol474 = symbolData_cjs.Symbol474;
exports.Symbol475 = symbolData_cjs.Symbol475;
exports.Symbol476 = symbolData_cjs.Symbol476;
exports.Symbol477 = symbolData_cjs.Symbol477;
exports.Symbol478 = symbolData_cjs.Symbol478;
exports.Symbol479 = symbolData_cjs.Symbol479;
exports.Symbol48 = symbolData_cjs.Symbol48;
exports.Symbol480 = symbolData_cjs.Symbol480;
exports.Symbol481 = symbolData_cjs.Symbol481;
exports.Symbol482 = symbolData_cjs.Symbol482;
exports.Symbol483 = symbolData_cjs.Symbol483;
exports.Symbol484 = symbolData_cjs.Symbol484;
exports.Symbol485 = symbolData_cjs.Symbol485;
exports.Symbol486 = symbolData_cjs.Symbol486;
exports.Symbol487 = symbolData_cjs.Symbol487;
exports.Symbol488 = symbolData_cjs.Symbol488;
exports.Symbol489 = symbolData_cjs.Symbol489;
exports.Symbol49 = symbolData_cjs.Symbol49;
exports.Symbol490 = symbolData_cjs.Symbol490;
exports.Symbol491 = symbolData_cjs.Symbol491;
exports.Symbol492 = symbolData_cjs.Symbol492;
exports.Symbol493 = symbolData_cjs.Symbol493;
exports.Symbol494 = symbolData_cjs.Symbol494;
exports.Symbol495 = symbolData_cjs.Symbol495;
exports.Symbol496 = symbolData_cjs.Symbol496;
exports.Symbol497 = symbolData_cjs.Symbol497;
exports.Symbol498 = symbolData_cjs.Symbol498;
exports.Symbol499 = symbolData_cjs.Symbol499;
exports.Symbol5 = symbolData_cjs.Symbol5;
exports.Symbol50 = symbolData_cjs.Symbol50;
exports.Symbol500 = symbolData_cjs.Symbol500;
exports.Symbol501 = symbolData_cjs.Symbol501;
exports.Symbol502 = symbolData_cjs.Symbol502;
exports.Symbol503 = symbolData_cjs.Symbol503;
exports.Symbol504 = symbolData_cjs.Symbol504;
exports.Symbol505 = symbolData_cjs.Symbol505;
exports.Symbol506 = symbolData_cjs.Symbol506;
exports.Symbol507 = symbolData_cjs.Symbol507;
exports.Symbol508 = symbolData_cjs.Symbol508;
exports.Symbol509 = symbolData_cjs.Symbol509;
exports.Symbol51 = symbolData_cjs.Symbol51;
exports.Symbol510 = symbolData_cjs.Symbol510;
exports.Symbol511 = symbolData_cjs.Symbol511;
exports.Symbol512 = symbolData_cjs.Symbol512;
exports.Symbol513 = symbolData_cjs.Symbol513;
exports.Symbol514 = symbolData_cjs.Symbol514;
exports.Symbol515 = symbolData_cjs.Symbol515;
exports.Symbol516 = symbolData_cjs.Symbol516;
exports.Symbol517 = symbolData_cjs.Symbol517;
exports.Symbol518 = symbolData_cjs.Symbol518;
exports.Symbol519 = symbolData_cjs.Symbol519;
exports.Symbol52 = symbolData_cjs.Symbol52;
exports.Symbol520 = symbolData_cjs.Symbol520;
exports.Symbol521 = symbolData_cjs.Symbol521;
exports.Symbol522 = symbolData_cjs.Symbol522;
exports.Symbol523 = symbolData_cjs.Symbol523;
exports.Symbol524 = symbolData_cjs.Symbol524;
exports.Symbol525 = symbolData_cjs.Symbol525;
exports.Symbol526 = symbolData_cjs.Symbol526;
exports.Symbol527 = symbolData_cjs.Symbol527;
exports.Symbol528 = symbolData_cjs.Symbol528;
exports.Symbol529 = symbolData_cjs.Symbol529;
exports.Symbol53 = symbolData_cjs.Symbol53;
exports.Symbol530 = symbolData_cjs.Symbol530;
exports.Symbol531 = symbolData_cjs.Symbol531;
exports.Symbol532 = symbolData_cjs.Symbol532;
exports.Symbol533 = symbolData_cjs.Symbol533;
exports.Symbol534 = symbolData_cjs.Symbol534;
exports.Symbol535 = symbolData_cjs.Symbol535;
exports.Symbol536 = symbolData_cjs.Symbol536;
exports.Symbol537 = symbolData_cjs.Symbol537;
exports.Symbol538 = symbolData_cjs.Symbol538;
exports.Symbol539 = symbolData_cjs.Symbol539;
exports.Symbol54 = symbolData_cjs.Symbol54;
exports.Symbol540 = symbolData_cjs.Symbol540;
exports.Symbol541 = symbolData_cjs.Symbol541;
exports.Symbol542 = symbolData_cjs.Symbol542;
exports.Symbol543 = symbolData_cjs.Symbol543;
exports.Symbol544 = symbolData_cjs.Symbol544;
exports.Symbol545 = symbolData_cjs.Symbol545;
exports.Symbol546 = symbolData_cjs.Symbol546;
exports.Symbol547 = symbolData_cjs.Symbol547;
exports.Symbol548 = symbolData_cjs.Symbol548;
exports.Symbol549 = symbolData_cjs.Symbol549;
exports.Symbol55 = symbolData_cjs.Symbol55;
exports.Symbol550 = symbolData_cjs.Symbol550;
exports.Symbol551 = symbolData_cjs.Symbol551;
exports.Symbol552 = symbolData_cjs.Symbol552;
exports.Symbol553 = symbolData_cjs.Symbol553;
exports.Symbol554 = symbolData_cjs.Symbol554;
exports.Symbol555 = symbolData_cjs.Symbol555;
exports.Symbol556 = symbolData_cjs.Symbol556;
exports.Symbol557 = symbolData_cjs.Symbol557;
exports.Symbol558 = symbolData_cjs.Symbol558;
exports.Symbol559 = symbolData_cjs.Symbol559;
exports.Symbol56 = symbolData_cjs.Symbol56;
exports.Symbol560 = symbolData_cjs.Symbol560;
exports.Symbol561 = symbolData_cjs.Symbol561;
exports.Symbol562 = symbolData_cjs.Symbol562;
exports.Symbol563 = symbolData_cjs.Symbol563;
exports.Symbol564 = symbolData_cjs.Symbol564;
exports.Symbol565 = symbolData_cjs.Symbol565;
exports.Symbol566 = symbolData_cjs.Symbol566;
exports.Symbol567 = symbolData_cjs.Symbol567;
exports.Symbol568 = symbolData_cjs.Symbol568;
exports.Symbol569 = symbolData_cjs.Symbol569;
exports.Symbol57 = symbolData_cjs.Symbol57;
exports.Symbol570 = symbolData_cjs.Symbol570;
exports.Symbol571 = symbolData_cjs.Symbol571;
exports.Symbol572 = symbolData_cjs.Symbol572;
exports.Symbol573 = symbolData_cjs.Symbol573;
exports.Symbol574 = symbolData_cjs.Symbol574;
exports.Symbol575 = symbolData_cjs.Symbol575;
exports.Symbol576 = symbolData_cjs.Symbol576;
exports.Symbol577 = symbolData_cjs.Symbol577;
exports.Symbol578 = symbolData_cjs.Symbol578;
exports.Symbol579 = symbolData_cjs.Symbol579;
exports.Symbol58 = symbolData_cjs.Symbol58;
exports.Symbol580 = symbolData_cjs.Symbol580;
exports.Symbol581 = symbolData_cjs.Symbol581;
exports.Symbol582 = symbolData_cjs.Symbol582;
exports.Symbol583 = symbolData_cjs.Symbol583;
exports.Symbol584 = symbolData_cjs.Symbol584;
exports.Symbol585 = symbolData_cjs.Symbol585;
exports.Symbol586 = symbolData_cjs.Symbol586;
exports.Symbol587 = symbolData_cjs.Symbol587;
exports.Symbol588 = symbolData_cjs.Symbol588;
exports.Symbol589 = symbolData_cjs.Symbol589;
exports.Symbol59 = symbolData_cjs.Symbol59;
exports.Symbol590 = symbolData_cjs.Symbol590;
exports.Symbol591 = symbolData_cjs.Symbol591;
exports.Symbol592 = symbolData_cjs.Symbol592;
exports.Symbol593 = symbolData_cjs.Symbol593;
exports.Symbol594 = symbolData_cjs.Symbol594;
exports.Symbol595 = symbolData_cjs.Symbol595;
exports.Symbol596 = symbolData_cjs.Symbol596;
exports.Symbol597 = symbolData_cjs.Symbol597;
exports.Symbol598 = symbolData_cjs.Symbol598;
exports.Symbol599 = symbolData_cjs.Symbol599;
exports.Symbol6 = symbolData_cjs.Symbol6;
exports.Symbol60 = symbolData_cjs.Symbol60;
exports.Symbol600 = symbolData_cjs.Symbol600;
exports.Symbol601 = symbolData_cjs.Symbol601;
exports.Symbol602 = symbolData_cjs.Symbol602;
exports.Symbol603 = symbolData_cjs.Symbol603;
exports.Symbol604 = symbolData_cjs.Symbol604;
exports.Symbol605 = symbolData_cjs.Symbol605;
exports.Symbol606 = symbolData_cjs.Symbol606;
exports.Symbol607 = symbolData_cjs.Symbol607;
exports.Symbol608 = symbolData_cjs.Symbol608;
exports.Symbol609 = symbolData_cjs.Symbol609;
exports.Symbol61 = symbolData_cjs.Symbol61;
exports.Symbol610 = symbolData_cjs.Symbol610;
exports.Symbol611 = symbolData_cjs.Symbol611;
exports.Symbol612 = symbolData_cjs.Symbol612;
exports.Symbol613 = symbolData_cjs.Symbol613;
exports.Symbol614 = symbolData_cjs.Symbol614;
exports.Symbol615 = symbolData_cjs.Symbol615;
exports.Symbol616 = symbolData_cjs.Symbol616;
exports.Symbol617 = symbolData_cjs.Symbol617;
exports.Symbol618 = symbolData_cjs.Symbol618;
exports.Symbol619 = symbolData_cjs.Symbol619;
exports.Symbol62 = symbolData_cjs.Symbol62;
exports.Symbol620 = symbolData_cjs.Symbol620;
exports.Symbol621 = symbolData_cjs.Symbol621;
exports.Symbol622 = symbolData_cjs.Symbol622;
exports.Symbol623 = symbolData_cjs.Symbol623;
exports.Symbol624 = symbolData_cjs.Symbol624;
exports.Symbol625 = symbolData_cjs.Symbol625;
exports.Symbol626 = symbolData_cjs.Symbol626;
exports.Symbol627 = symbolData_cjs.Symbol627;
exports.Symbol628 = symbolData_cjs.Symbol628;
exports.Symbol629 = symbolData_cjs.Symbol629;
exports.Symbol63 = symbolData_cjs.Symbol63;
exports.Symbol630 = symbolData_cjs.Symbol630;
exports.Symbol631 = symbolData_cjs.Symbol631;
exports.Symbol632 = symbolData_cjs.Symbol632;
exports.Symbol633 = symbolData_cjs.Symbol633;
exports.Symbol634 = symbolData_cjs.Symbol634;
exports.Symbol635 = symbolData_cjs.Symbol635;
exports.Symbol636 = symbolData_cjs.Symbol636;
exports.Symbol637 = symbolData_cjs.Symbol637;
exports.Symbol638 = symbolData_cjs.Symbol638;
exports.Symbol639 = symbolData_cjs.Symbol639;
exports.Symbol64 = symbolData_cjs.Symbol64;
exports.Symbol640 = symbolData_cjs.Symbol640;
exports.Symbol641 = symbolData_cjs.Symbol641;
exports.Symbol642 = symbolData_cjs.Symbol642;
exports.Symbol643 = symbolData_cjs.Symbol643;
exports.Symbol644 = symbolData_cjs.Symbol644;
exports.Symbol645 = symbolData_cjs.Symbol645;
exports.Symbol646 = symbolData_cjs.Symbol646;
exports.Symbol647 = symbolData_cjs.Symbol647;
exports.Symbol648 = symbolData_cjs.Symbol648;
exports.Symbol649 = symbolData_cjs.Symbol649;
exports.Symbol65 = symbolData_cjs.Symbol65;
exports.Symbol650 = symbolData_cjs.Symbol650;
exports.Symbol651 = symbolData_cjs.Symbol651;
exports.Symbol652 = symbolData_cjs.Symbol652;
exports.Symbol653 = symbolData_cjs.Symbol653;
exports.Symbol654 = symbolData_cjs.Symbol654;
exports.Symbol655 = symbolData_cjs.Symbol655;
exports.Symbol656 = symbolData_cjs.Symbol656;
exports.Symbol657 = symbolData_cjs.Symbol657;
exports.Symbol658 = symbolData_cjs.Symbol658;
exports.Symbol659 = symbolData_cjs.Symbol659;
exports.Symbol66 = symbolData_cjs.Symbol66;
exports.Symbol660 = symbolData_cjs.Symbol660;
exports.Symbol661 = symbolData_cjs.Symbol661;
exports.Symbol662 = symbolData_cjs.Symbol662;
exports.Symbol663 = symbolData_cjs.Symbol663;
exports.Symbol664 = symbolData_cjs.Symbol664;
exports.Symbol665 = symbolData_cjs.Symbol665;
exports.Symbol666 = symbolData_cjs.Symbol666;
exports.Symbol667 = symbolData_cjs.Symbol667;
exports.Symbol668 = symbolData_cjs.Symbol668;
exports.Symbol669 = symbolData_cjs.Symbol669;
exports.Symbol67 = symbolData_cjs.Symbol67;
exports.Symbol670 = symbolData_cjs.Symbol670;
exports.Symbol671 = symbolData_cjs.Symbol671;
exports.Symbol672 = symbolData_cjs.Symbol672;
exports.Symbol673 = symbolData_cjs.Symbol673;
exports.Symbol674 = symbolData_cjs.Symbol674;
exports.Symbol675 = symbolData_cjs.Symbol675;
exports.Symbol676 = symbolData_cjs.Symbol676;
exports.Symbol677 = symbolData_cjs.Symbol677;
exports.Symbol678 = symbolData_cjs.Symbol678;
exports.Symbol679 = symbolData_cjs.Symbol679;
exports.Symbol68 = symbolData_cjs.Symbol68;
exports.Symbol680 = symbolData_cjs.Symbol680;
exports.Symbol681 = symbolData_cjs.Symbol681;
exports.Symbol682 = symbolData_cjs.Symbol682;
exports.Symbol683 = symbolData_cjs.Symbol683;
exports.Symbol684 = symbolData_cjs.Symbol684;
exports.Symbol685 = symbolData_cjs.Symbol685;
exports.Symbol686 = symbolData_cjs.Symbol686;
exports.Symbol687 = symbolData_cjs.Symbol687;
exports.Symbol688 = symbolData_cjs.Symbol688;
exports.Symbol689 = symbolData_cjs.Symbol689;
exports.Symbol69 = symbolData_cjs.Symbol69;
exports.Symbol690 = symbolData_cjs.Symbol690;
exports.Symbol691 = symbolData_cjs.Symbol691;
exports.Symbol692 = symbolData_cjs.Symbol692;
exports.Symbol693 = symbolData_cjs.Symbol693;
exports.Symbol694 = symbolData_cjs.Symbol694;
exports.Symbol695 = symbolData_cjs.Symbol695;
exports.Symbol696 = symbolData_cjs.Symbol696;
exports.Symbol697 = symbolData_cjs.Symbol697;
exports.Symbol698 = symbolData_cjs.Symbol698;
exports.Symbol699 = symbolData_cjs.Symbol699;
exports.Symbol7 = symbolData_cjs.Symbol7;
exports.Symbol70 = symbolData_cjs.Symbol70;
exports.Symbol700 = symbolData_cjs.Symbol700;
exports.Symbol701 = symbolData_cjs.Symbol701;
exports.Symbol702 = symbolData_cjs.Symbol702;
exports.Symbol703 = symbolData_cjs.Symbol703;
exports.Symbol704 = symbolData_cjs.Symbol704;
exports.Symbol705 = symbolData_cjs.Symbol705;
exports.Symbol706 = symbolData_cjs.Symbol706;
exports.Symbol707 = symbolData_cjs.Symbol707;
exports.Symbol708 = symbolData_cjs.Symbol708;
exports.Symbol709 = symbolData_cjs.Symbol709;
exports.Symbol71 = symbolData_cjs.Symbol71;
exports.Symbol710 = symbolData_cjs.Symbol710;
exports.Symbol711 = symbolData_cjs.Symbol711;
exports.Symbol712 = symbolData_cjs.Symbol712;
exports.Symbol713 = symbolData_cjs.Symbol713;
exports.Symbol714 = symbolData_cjs.Symbol714;
exports.Symbol715 = symbolData_cjs.Symbol715;
exports.Symbol716 = symbolData_cjs.Symbol716;
exports.Symbol717 = symbolData_cjs.Symbol717;
exports.Symbol718 = symbolData_cjs.Symbol718;
exports.Symbol719 = symbolData_cjs.Symbol719;
exports.Symbol72 = symbolData_cjs.Symbol72;
exports.Symbol720 = symbolData_cjs.Symbol720;
exports.Symbol721 = symbolData_cjs.Symbol721;
exports.Symbol722 = symbolData_cjs.Symbol722;
exports.Symbol723 = symbolData_cjs.Symbol723;
exports.Symbol724 = symbolData_cjs.Symbol724;
exports.Symbol725 = symbolData_cjs.Symbol725;
exports.Symbol726 = symbolData_cjs.Symbol726;
exports.Symbol727 = symbolData_cjs.Symbol727;
exports.Symbol728 = symbolData_cjs.Symbol728;
exports.Symbol729 = symbolData_cjs.Symbol729;
exports.Symbol73 = symbolData_cjs.Symbol73;
exports.Symbol730 = symbolData_cjs.Symbol730;
exports.Symbol731 = symbolData_cjs.Symbol731;
exports.Symbol732 = symbolData_cjs.Symbol732;
exports.Symbol733 = symbolData_cjs.Symbol733;
exports.Symbol734 = symbolData_cjs.Symbol734;
exports.Symbol735 = symbolData_cjs.Symbol735;
exports.Symbol736 = symbolData_cjs.Symbol736;
exports.Symbol737 = symbolData_cjs.Symbol737;
exports.Symbol738 = symbolData_cjs.Symbol738;
exports.Symbol739 = symbolData_cjs.Symbol739;
exports.Symbol74 = symbolData_cjs.Symbol74;
exports.Symbol740 = symbolData_cjs.Symbol740;
exports.Symbol741 = symbolData_cjs.Symbol741;
exports.Symbol742 = symbolData_cjs.Symbol742;
exports.Symbol743 = symbolData_cjs.Symbol743;
exports.Symbol744 = symbolData_cjs.Symbol744;
exports.Symbol745 = symbolData_cjs.Symbol745;
exports.Symbol746 = symbolData_cjs.Symbol746;
exports.Symbol747 = symbolData_cjs.Symbol747;
exports.Symbol748 = symbolData_cjs.Symbol748;
exports.Symbol749 = symbolData_cjs.Symbol749;
exports.Symbol75 = symbolData_cjs.Symbol75;
exports.Symbol750 = symbolData_cjs.Symbol750;
exports.Symbol751 = symbolData_cjs.Symbol751;
exports.Symbol752 = symbolData_cjs.Symbol752;
exports.Symbol753 = symbolData_cjs.Symbol753;
exports.Symbol754 = symbolData_cjs.Symbol754;
exports.Symbol755 = symbolData_cjs.Symbol755;
exports.Symbol756 = symbolData_cjs.Symbol756;
exports.Symbol757 = symbolData_cjs.Symbol757;
exports.Symbol758 = symbolData_cjs.Symbol758;
exports.Symbol759 = symbolData_cjs.Symbol759;
exports.Symbol76 = symbolData_cjs.Symbol76;
exports.Symbol760 = symbolData_cjs.Symbol760;
exports.Symbol761 = symbolData_cjs.Symbol761;
exports.Symbol762 = symbolData_cjs.Symbol762;
exports.Symbol763 = symbolData_cjs.Symbol763;
exports.Symbol764 = symbolData_cjs.Symbol764;
exports.Symbol765 = symbolData_cjs.Symbol765;
exports.Symbol766 = symbolData_cjs.Symbol766;
exports.Symbol767 = symbolData_cjs.Symbol767;
exports.Symbol768 = symbolData_cjs.Symbol768;
exports.Symbol769 = symbolData_cjs.Symbol769;
exports.Symbol77 = symbolData_cjs.Symbol77;
exports.Symbol770 = symbolData_cjs.Symbol770;
exports.Symbol771 = symbolData_cjs.Symbol771;
exports.Symbol772 = symbolData_cjs.Symbol772;
exports.Symbol773 = symbolData_cjs.Symbol773;
exports.Symbol774 = symbolData_cjs.Symbol774;
exports.Symbol775 = symbolData_cjs.Symbol775;
exports.Symbol776 = symbolData_cjs.Symbol776;
exports.Symbol777 = symbolData_cjs.Symbol777;
exports.Symbol778 = symbolData_cjs.Symbol778;
exports.Symbol779 = symbolData_cjs.Symbol779;
exports.Symbol78 = symbolData_cjs.Symbol78;
exports.Symbol780 = symbolData_cjs.Symbol780;
exports.Symbol781 = symbolData_cjs.Symbol781;
exports.Symbol782 = symbolData_cjs.Symbol782;
exports.Symbol783 = symbolData_cjs.Symbol783;
exports.Symbol784 = symbolData_cjs.Symbol784;
exports.Symbol785 = symbolData_cjs.Symbol785;
exports.Symbol786 = symbolData_cjs.Symbol786;
exports.Symbol787 = symbolData_cjs.Symbol787;
exports.Symbol788 = symbolData_cjs.Symbol788;
exports.Symbol789 = symbolData_cjs.Symbol789;
exports.Symbol79 = symbolData_cjs.Symbol79;
exports.Symbol790 = symbolData_cjs.Symbol790;
exports.Symbol791 = symbolData_cjs.Symbol791;
exports.Symbol792 = symbolData_cjs.Symbol792;
exports.Symbol793 = symbolData_cjs.Symbol793;
exports.Symbol794 = symbolData_cjs.Symbol794;
exports.Symbol795 = symbolData_cjs.Symbol795;
exports.Symbol796 = symbolData_cjs.Symbol796;
exports.Symbol797 = symbolData_cjs.Symbol797;
exports.Symbol798 = symbolData_cjs.Symbol798;
exports.Symbol799 = symbolData_cjs.Symbol799;
exports.Symbol80 = symbolData_cjs.Symbol80;
exports.Symbol800 = symbolData_cjs.Symbol800;
exports.Symbol801 = symbolData_cjs.Symbol801;
exports.Symbol802 = symbolData_cjs.Symbol802;
exports.Symbol803 = symbolData_cjs.Symbol803;
exports.Symbol804 = symbolData_cjs.Symbol804;
exports.Symbol805 = symbolData_cjs.Symbol805;
exports.Symbol806 = symbolData_cjs.Symbol806;
exports.Symbol807 = symbolData_cjs.Symbol807;
exports.Symbol808 = symbolData_cjs.Symbol808;
exports.Symbol809 = symbolData_cjs.Symbol809;
exports.Symbol81 = symbolData_cjs.Symbol81;
exports.Symbol810 = symbolData_cjs.Symbol810;
exports.Symbol811 = symbolData_cjs.Symbol811;
exports.Symbol812 = symbolData_cjs.Symbol812;
exports.Symbol813 = symbolData_cjs.Symbol813;
exports.Symbol814 = symbolData_cjs.Symbol814;
exports.Symbol815 = symbolData_cjs.Symbol815;
exports.Symbol816 = symbolData_cjs.Symbol816;
exports.Symbol817 = symbolData_cjs.Symbol817;
exports.Symbol818 = symbolData_cjs.Symbol818;
exports.Symbol819 = symbolData_cjs.Symbol819;
exports.Symbol82 = symbolData_cjs.Symbol82;
exports.Symbol820 = symbolData_cjs.Symbol820;
exports.Symbol821 = symbolData_cjs.Symbol821;
exports.Symbol822 = symbolData_cjs.Symbol822;
exports.Symbol823 = symbolData_cjs.Symbol823;
exports.Symbol824 = symbolData_cjs.Symbol824;
exports.Symbol825 = symbolData_cjs.Symbol825;
exports.Symbol826 = symbolData_cjs.Symbol826;
exports.Symbol827 = symbolData_cjs.Symbol827;
exports.Symbol828 = symbolData_cjs.Symbol828;
exports.Symbol829 = symbolData_cjs.Symbol829;
exports.Symbol83 = symbolData_cjs.Symbol83;
exports.Symbol830 = symbolData_cjs.Symbol830;
exports.Symbol831 = symbolData_cjs.Symbol831;
exports.Symbol832 = symbolData_cjs.Symbol832;
exports.Symbol833 = symbolData_cjs.Symbol833;
exports.Symbol834 = symbolData_cjs.Symbol834;
exports.Symbol835 = symbolData_cjs.Symbol835;
exports.Symbol836 = symbolData_cjs.Symbol836;
exports.Symbol837 = symbolData_cjs.Symbol837;
exports.Symbol838 = symbolData_cjs.Symbol838;
exports.Symbol839 = symbolData_cjs.Symbol839;
exports.Symbol84 = symbolData_cjs.Symbol84;
exports.Symbol840 = symbolData_cjs.Symbol840;
exports.Symbol841 = symbolData_cjs.Symbol841;
exports.Symbol842 = symbolData_cjs.Symbol842;
exports.Symbol843 = symbolData_cjs.Symbol843;
exports.Symbol844 = symbolData_cjs.Symbol844;
exports.Symbol845 = symbolData_cjs.Symbol845;
exports.Symbol846 = symbolData_cjs.Symbol846;
exports.Symbol847 = symbolData_cjs.Symbol847;
exports.Symbol848 = symbolData_cjs.Symbol848;
exports.Symbol849 = symbolData_cjs.Symbol849;
exports.Symbol85 = symbolData_cjs.Symbol85;
exports.Symbol850 = symbolData_cjs.Symbol850;
exports.Symbol851 = symbolData_cjs.Symbol851;
exports.Symbol852 = symbolData_cjs.Symbol852;
exports.Symbol853 = symbolData_cjs.Symbol853;
exports.Symbol854 = symbolData_cjs.Symbol854;
exports.Symbol855 = symbolData_cjs.Symbol855;
exports.Symbol856 = symbolData_cjs.Symbol856;
exports.Symbol857 = symbolData_cjs.Symbol857;
exports.Symbol858 = symbolData_cjs.Symbol858;
exports.Symbol859 = symbolData_cjs.Symbol859;
exports.Symbol86 = symbolData_cjs.Symbol86;
exports.Symbol860 = symbolData_cjs.Symbol860;
exports.Symbol861 = symbolData_cjs.Symbol861;
exports.Symbol862 = symbolData_cjs.Symbol862;
exports.Symbol863 = symbolData_cjs.Symbol863;
exports.Symbol864 = symbolData_cjs.Symbol864;
exports.Symbol865 = symbolData_cjs.Symbol865;
exports.Symbol866 = symbolData_cjs.Symbol866;
exports.Symbol867 = symbolData_cjs.Symbol867;
exports.Symbol868 = symbolData_cjs.Symbol868;
exports.Symbol869 = symbolData_cjs.Symbol869;
exports.Symbol87 = symbolData_cjs.Symbol87;
exports.Symbol870 = symbolData_cjs.Symbol870;
exports.Symbol871 = symbolData_cjs.Symbol871;
exports.Symbol872 = symbolData_cjs.Symbol872;
exports.Symbol873 = symbolData_cjs.Symbol873;
exports.Symbol874 = symbolData_cjs.Symbol874;
exports.Symbol875 = symbolData_cjs.Symbol875;
exports.Symbol876 = symbolData_cjs.Symbol876;
exports.Symbol877 = symbolData_cjs.Symbol877;
exports.Symbol878 = symbolData_cjs.Symbol878;
exports.Symbol879 = symbolData_cjs.Symbol879;
exports.Symbol88 = symbolData_cjs.Symbol88;
exports.Symbol880 = symbolData_cjs.Symbol880;
exports.Symbol881 = symbolData_cjs.Symbol881;
exports.Symbol882 = symbolData_cjs.Symbol882;
exports.Symbol883 = symbolData_cjs.Symbol883;
exports.Symbol884 = symbolData_cjs.Symbol884;
exports.Symbol885 = symbolData_cjs.Symbol885;
exports.Symbol886 = symbolData_cjs.Symbol886;
exports.Symbol887 = symbolData_cjs.Symbol887;
exports.Symbol888 = symbolData_cjs.Symbol888;
exports.Symbol889 = symbolData_cjs.Symbol889;
exports.Symbol89 = symbolData_cjs.Symbol89;
exports.Symbol890 = symbolData_cjs.Symbol890;
exports.Symbol891 = symbolData_cjs.Symbol891;
exports.Symbol892 = symbolData_cjs.Symbol892;
exports.Symbol893 = symbolData_cjs.Symbol893;
exports.Symbol894 = symbolData_cjs.Symbol894;
exports.Symbol895 = symbolData_cjs.Symbol895;
exports.Symbol896 = symbolData_cjs.Symbol896;
exports.Symbol897 = symbolData_cjs.Symbol897;
exports.Symbol898 = symbolData_cjs.Symbol898;
exports.Symbol899 = symbolData_cjs.Symbol899;
exports.Symbol9 = symbolData_cjs.Symbol9;
exports.Symbol90 = symbolData_cjs.Symbol90;
exports.Symbol900 = symbolData_cjs.Symbol900;
exports.Symbol901 = symbolData_cjs.Symbol901;
exports.Symbol902 = symbolData_cjs.Symbol902;
exports.Symbol903 = symbolData_cjs.Symbol903;
exports.Symbol904 = symbolData_cjs.Symbol904;
exports.Symbol905 = symbolData_cjs.Symbol905;
exports.Symbol906 = symbolData_cjs.Symbol906;
exports.Symbol907 = symbolData_cjs.Symbol907;
exports.Symbol908 = symbolData_cjs.Symbol908;
exports.Symbol909 = symbolData_cjs.Symbol909;
exports.Symbol91 = symbolData_cjs.Symbol91;
exports.Symbol910 = symbolData_cjs.Symbol910;
exports.Symbol911 = symbolData_cjs.Symbol911;
exports.Symbol912 = symbolData_cjs.Symbol912;
exports.Symbol913 = symbolData_cjs.Symbol913;
exports.Symbol914 = symbolData_cjs.Symbol914;
exports.Symbol915 = symbolData_cjs.Symbol915;
exports.Symbol916 = symbolData_cjs.Symbol916;
exports.Symbol917 = symbolData_cjs.Symbol917;
exports.Symbol918 = symbolData_cjs.Symbol918;
exports.Symbol919 = symbolData_cjs.Symbol919;
exports.Symbol92 = symbolData_cjs.Symbol92;
exports.Symbol920 = symbolData_cjs.Symbol920;
exports.Symbol921 = symbolData_cjs.Symbol921;
exports.Symbol922 = symbolData_cjs.Symbol922;
exports.Symbol923 = symbolData_cjs.Symbol923;
exports.Symbol924 = symbolData_cjs.Symbol924;
exports.Symbol925 = symbolData_cjs.Symbol925;
exports.Symbol926 = symbolData_cjs.Symbol926;
exports.Symbol927 = symbolData_cjs.Symbol927;
exports.Symbol928 = symbolData_cjs.Symbol928;
exports.Symbol929 = symbolData_cjs.Symbol929;
exports.Symbol93 = symbolData_cjs.Symbol93;
exports.Symbol930 = symbolData_cjs.Symbol930;
exports.Symbol931 = symbolData_cjs.Symbol931;
exports.Symbol932 = symbolData_cjs.Symbol932;
exports.Symbol933 = symbolData_cjs.Symbol933;
exports.Symbol934 = symbolData_cjs.Symbol934;
exports.Symbol935 = symbolData_cjs.Symbol935;
exports.Symbol936 = symbolData_cjs.Symbol936;
exports.Symbol937 = symbolData_cjs.Symbol937;
exports.Symbol938 = symbolData_cjs.Symbol938;
exports.Symbol939 = symbolData_cjs.Symbol939;
exports.Symbol94 = symbolData_cjs.Symbol94;
exports.Symbol940 = symbolData_cjs.Symbol940;
exports.Symbol941 = symbolData_cjs.Symbol941;
exports.Symbol942 = symbolData_cjs.Symbol942;
exports.Symbol943 = symbolData_cjs.Symbol943;
exports.Symbol944 = symbolData_cjs.Symbol944;
exports.Symbol945 = symbolData_cjs.Symbol945;
exports.Symbol946 = symbolData_cjs.Symbol946;
exports.Symbol95 = symbolData_cjs.Symbol95;
exports.Symbol96 = symbolData_cjs.Symbol96;
exports.Symbol97 = symbolData_cjs.Symbol97;
exports.Symbol98 = symbolData_cjs.Symbol98;
exports.Symbol99 = symbolData_cjs.Symbol99;
exports.FighterHolder = FighterHolder;
