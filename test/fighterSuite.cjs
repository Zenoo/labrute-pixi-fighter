const assert = require('node:assert/strict');
const { test } = require('node:test');

module.exports = (pixi, { FighterHolder, Symbol475, Symbol385, Symbol121 }) => {
// Exercise real Pixi filters and objects; only rasterization and GPU probing
// need substitutes in Node. The browser regression uses the real renderer.
pixi.DOMAdapter.set({ ...pixi.DOMAdapter.get(), createCanvas: () => ({ getContext: () => null }) });
const loads = [];
const colorBakes = [];
let pending = null;
pixi.Assets.load = async (request) => {
  loads.push(request);
  if (pending) await pending;
  const cached = pixi.Assets.cache.get('fighter-test-texture');
  assert.equal(cached, pixi.Texture.EMPTY);
  return cached;
};
pixi.Assets.cache.set('fighter-test-texture', pixi.Texture.EMPTY);
const appearance = (overrides = {}) => ({
  type: 'brute',
  name: 'test',
  model: 'male',
  team: 'L',
  shield: false,
  parts: Object.fromEntries(
    ['p1', 'p1a', 'p1b', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p7b', 'p8'].map((key) => [key, 0]),
  ),
  colors: Object.fromEntries(
    [
      'col0',
      'col0a',
      'col0c',
      'col1',
      'col1a',
      'col1b',
      'col1c',
      'col1d',
      'col2',
      'col2a',
      'col2b',
      'col3',
      'col3b',
      'col4',
      'col4a',
      'col4b',
    ].map((key) => [key, '#ffffff']),
  ),
  width: 50,
  height: 80,
  ...overrides,
});

const application = (resolution = 1) => {
  const handlers = new Set();
  return {
    renderer: { resolution, generateTexture: (target) => {
      // This is the cross-runtime instanceof check that originally failed.
      const container = target.target ?? target;
      assert.ok(container instanceof pixi.Container);
      if (target.target) colorBakes.push({
        name: container.label,
        matrices: (container.filters ?? []).filter((filter) => filter instanceof pixi.ColorMatrixFilter)
          .map((filter) => [...filter.matrix]),
      });
      return pixi.Texture.EMPTY;
    } },
    ticker: {
      elapsedMS: 34,
      add: (handler) => handlers.add(handler),
      remove: (handler) => handlers.delete(handler),
      tick: () => [...handlers].forEach((handler) => handler()),
      handlers,
    },
  };
};

test('package retains symbol exports and exports the renderer', () => {
  assert.equal(Symbol475.name, 'Symbol475');
  assert.equal(typeof FighterHolder, 'function');
  assert.equal(Symbol121.frames[0], Symbol121.frames[1], 'Held frames should share their placement array');
});

test('hurt poses retain the source controller origin through seeks and animation changes', async () => {
  for (const [model, animation, controller, symbol] of [
    ['female', 'hit', 881, 851], ['male', 'hit-0', 547, 488],
  ]) {
    const source = require(`../src/json/Symbol${controller}.json`).frames.flat()
      .find((part) => part.name === `Symbol${symbol}`);
    for (const team of ['L', 'R']) for (const scale of [1, 2.5]) {
      const holder = new FighterHolder(application(), appearance({ model, team }), { current: 1 }, scale);
      await holder.ready;
      holder.container.position.set(123, 456);
      const render = holder.container.children[0];
      for (const frame of [0, 5, 14]) {
        holder.renderPlaybackFrame({ animation, frame, airborne: false });
        assert.equal(render.y, source.transform.ty * scale);
        assert.equal(holder.container.y, 456);
        assert.equal(holder.shadow.y, 0);
        holder.setColors({ col3: '#ffffff' });
        assert.equal(render.y, source.transform.ty * scale);
      }
      holder.setAnimation('idle');
      assert.equal(render.y, 0, 'Hurt offset must not leak into idle');
      holder.setAnimation(animation);
      holder.setAnimation('run');
      assert.equal(render.y, 0, 'Hurt offset must not leak into run');
      holder.destroy();
    }
  }
});

test('renders every model, reuses sprites, and detaches its ticker on destroy', async () => {
  for (const model of ['male', 'female', 'dog', 'bear']) {
    const app = application();
    const holder = new FighterHolder(
      app,
      appearance({ model, type: model === 'dog' || model === 'bear' ? 'pet' : 'brute' }),
      { current: 1 },
      2,
    );
    await holder.ready;
    assert.ok(holder.container instanceof pixi.Container);
    assert.ok(holder.shadow instanceof pixi.Container);
    assert.ok(holder.svgs.every((sprite) => sprite instanceof pixi.Container));
    assert.equal(holder.loaded, true);
    assert.equal(app.ticker.handlers.size, 1);
    assert.equal(holder.baseWidth, 100);
    assert.equal(holder.baseHeight, 160);
    assert.equal(holder.container.scale.x, model === 'dog' ? -1 : 1);
    holder.weapon = 'sword';
    holder.shield = true;
    holder.setAnimation('idle');
    const sprites = [...holder.svgs];
    holder.setAnimation('idle');
    assert.deepEqual(holder.svgs, sprites);
    assert.ok(sprites.some((sprite) => sprite.visible));
    app.ticker.tick();
    holder.destroy();
    holder.destroy();
    assert.equal(app.ticker.handlers.size, 0);
    assert.equal(holder.container.destroyed, true);
    assert.equal(pixi.Texture.EMPTY.destroyed, false);
  }
});

test('shares SVG textures and increases rasterization resolution for larger models', async () => {
  const first = new FighterHolder(application(), appearance(), { current: 1 });
  await first.ready;
  const count = loads.length;
  const second = new FighterHolder(application(), appearance(), { current: 1 });
  await second.ready;
  assert.equal(loads.length, count);
  const larger = new FighterHolder(application(2), appearance(), { current: 1 }, 3);
  await larger.ready;
  assert.ok(loads.length > count);
  assert.ok(loads.slice(count).some(({ data }) => data.resolution >= 6));
  assert.ok(loads.every(({ data }) => data.parseAsGraphicsContext === false));
  [first, second, larger].forEach((holder) => holder.destroy());
});

test('thin strokes scale with fighter size and DPR without magnifying nested SVG units', async () => {
  const source = Symbol385.parts.find((part) => part.type === 'svg').svg;
  const signature = source.match(/\bd="([^"]+)"/)[1];
  const authored = [...source.matchAll(/\sstroke-width="([^"]+)"/g)].map((match) => Number(match[1]));

  for (const [scale, resolution] of [[0.75, 1], [2.75, 1], [2.75, 2]]) {
    const config = appearance();
    config.parts.p3 = 3;
    const before = loads.length;
    const holder = new FighterHolder(application(resolution), config, { current: 1 }, scale);
    await holder.ready;
    try {
      let checked = 0;
      for (const request of loads.slice(before)) {
        const svg = decodeURIComponent(request.src.slice(request.src.indexOf(',') + 1));
        if (!svg.includes(signature)) continue;
        const widened = svg.includes('<g clip-path="url(#fighter-outline)">')
          ? svg.slice(svg.indexOf('<g clip-path="url(#fighter-outline)">')) : svg;
        const widths = [...widened.matchAll(/\sstroke-width="([^"]+)"/g)].map((match) => Number(match[1]));
        assert.equal(widths.length, authored.length);
        for (let index = 0; index < widths.length; index++) {
          const expected = Math.max(authored[index], scale * resolution / request.data.resolution);
          assert.ok(Math.abs(widths[index] - expected) < 1e-10,
            `Incorrect stroke width at scale ${scale}, DPR ${resolution}`);
          checked++;
        }
      }
      assert.ok(checked > 0, 'The regression did not rasterize any thin outlines');
      const count = loads.length;
      const matching = new FighterHolder(application(resolution), config, { current: 1 }, scale);
      await matching.ready;
      assert.equal(loads.length, count, 'Matching stroke textures were not shared');
      matching.destroy();
    } finally {
      holder.destroy();
    }
  }
});

test('nearby fighter scales cannot share incompatible base or colored stroke textures', async () => {
  const originalLoad = pixi.Assets.load;
  const holders = [];
  pixi.Assets.load = async (request) => {
    loads.push(request);
    const texture = new pixi.Texture({ source: new pixi.TextureSource({ width: 24, height: 24 }) });
    return texture;
  };
  try {
    const app = application();
    const config = appearance();
    config.parts.p3 = 3;
    config.colors = Object.fromEntries(Object.keys(config.colors).map((key) => [key, '#dd8844']));
    const captures = [];
    for (const scale of [2.751, 2.752]) {
      const before = loads.length;
      const baked = colorBakes.length;
      const holder = new FighterHolder(app, config, { current: 1 }, scale);
      holders.push(holder);
      await holder.ready;
      holder.setAnimation('idle');
      assert.ok(colorBakes.length > baked, 'A different stroke minimum reused colored pixels');
      captures.push(loads.slice(before));
    }
    // At these nearby scales, integer raster buckets overlap. Different stroke
    // minima must still produce distinct source URLs and colored variants.
    const source = Symbol385.parts.find((part) => part.type === 'svg').svg;
    const signature = source.match(/\bd="([^"]+)"/)[1];
    const find = (requests) => requests.find((request) => decodeURIComponent(request.src).includes(signature));
    const first = find(captures[0]);
    const second = find(captures[1]);
    assert.ok(first && second, 'A different stroke minimum reused a base texture');
    assert.equal(first.data.resolution, second.data.resolution, 'Regression needs a shared raster bucket');
    assert.notEqual(first.src, second.src, 'Stroke minima collided in the SVG cache');
  } finally {
    holders.forEach((holder) => holder.destroy());
    pixi.Assets.load = originalLoad;
  }
});

test('supports seeking, playback restoration, equipment changes and reverse events', async () => {
  const app = application();
  const holder = new FighterHolder(app, appearance(), { current: 1 });
  await holder.ready;
  holder.setAnimation('fist', 2);
  const saved = holder.capturePlaybackFrame();
  holder.setAnimation('run', 0, true);
  holder.setAirborn(true, true);
  assert.equal(holder.animation, 'fist');
  assert.equal(holder.seekPose.animation, 'run');
  assert.equal(holder.seekPose.airborne, true);
  holder.setAnimation('run');
  holder.weapon = 'axe';
  holder.shield = true;
  holder.renderPlaybackFrame(saved);
  assert.deepEqual(holder.capturePlaybackFrame(), saved);
  app.ticker.tick();
  assert.deepEqual(holder.capturePlaybackFrame(), saved);
  holder.weapon = null;
  holder.renderPlaybackFrame(saved);
  assert.ok(
    holder.svgs.filter((sprite) => sprite.label === 'Symbol39').every((sprite) => !sprite.visible),
  );
  const events = [];
  holder.once('fist:start', (event) => events.push(event));
  holder.animationSpeed = -1;
  holder.setAnimation('fist', 1);
  app.ticker.tick();
  app.ticker.tick();
  assert.deepEqual(events, ['fist:start']);
  holder.destroy();
});

test('supports caller styling and dynamic idle animation overrides', async () => {
  const filter = { resolution: 1 };
  const holder = new FighterHolder(
    application(),
    appearance({ filters: [filter], idleAnimation: 'monk' }),
    { current: 1 },
  );
  await holder.ready;
  holder.setAnimation('idle');
  assert.equal(holder.animation, 'monk');
  assert.equal(filter.resolution, 'inherit');
  holder.idleAnimation = 'idle';
  holder.setAnimation('idle');
  assert.equal(holder.animation, 'idle');
  holder.destroy();
});

test('recolors the current pose without replacing sprites, loading assets or advancing playback', async () => {
  const app = application();
  const holder = new FighterHolder(app, appearance(), { current: 1 });

  // Applying colors before readiness should also be safe for asynchronous callers.
  holder.setColors({ col0: '#ff0000' });
  await holder.ready;
  holder.setAnimation('fist', 2);
  holder.pause();

  const pose = holder.capturePlaybackFrame();
  const sprites = [...holder.svgs];
  const assetLoadCount = loads.length;
  const green = Object.fromEntries(Object.keys(appearance().colors).map((key) => [key, '#00ff00']));

  holder.setColors(green);

  assert.deepEqual(holder.capturePlaybackFrame(), pose);
  assert.deepEqual(holder.svgs, sprites);
  assert.equal(loads.length, assetLoadCount);
  assert.ok(colorBakes.some((bake) => bake.matrices.some((matrix) =>
    matrix[4] === -1 && matrix[9] === 0 && matrix[14] === -1)));

  app.ticker.tick();
  assert.deepEqual(holder.capturePlaybackFrame(), pose);

  holder.play();
  app.ticker.tick();
  app.ticker.tick();
  assert.equal(holder.capturePlaybackFrame().frame, 3);

  holder.destroy();
  assert.doesNotThrow(() => holder.setColors(green));
});

test('armor 6 colors reused shapes by placement rather than their shared symbol name', async () => {
  const config = appearance();
  config.parts.p7 = 6;
  config.colors.col0 = '#112233';
  config.colors.col2 = '#ee7744';
  const holder = new FighterHolder(application(), config, { current: 1 });
  await holder.ready;
  const before = colorBakes.length;
  holder.setAnimation('idle');

  const offsets = colorBakes.slice(before).filter((bake) => bake.name === 'Symbol81')
    .flatMap((bake) => bake.matrices).map((matrix) => Math.round(matrix[4] * 255));

  assert.ok(offsets.includes(0x11 - 255), 'Skin placement lost its color slot');
  assert.ok(offsets.includes(0xee - 255), 'Armor placement incorrectly reused the skin color slot');
  holder.destroy();
});

test('male and female irises follow col3 through cached live recoloring', async () => {
  for (const [model, irisName] of [['male', 'Symbol346'], ['female', 'Symbol355Iris']]) {
    const config = appearance({ model });
    config.colors.col3 = '#ff0000';
    const holder = new FighterHolder(application(), config, { current: 1 });
    await holder.ready;
    const before = colorBakes.length;
    holder.setAnimation('idle');
    const sprites = [...holder.svgs];
    const assetLoads = loads.length;

    assert.ok(colorBakes.slice(before).some((bake) => bake.name === irisName
      && bake.matrices.some((matrix) => matrix[4] === 0 && matrix[9] === -1 && matrix[14] === -1)),
    `${model}: iris did not use col3`);

    const recolor = colorBakes.length;
    holder.setColors({ col3: '#00ff00' });
    assert.ok(colorBakes.slice(recolor).some((bake) => bake.name === irisName
      && bake.matrices.some((matrix) => matrix[4] === -1 && matrix[9] === 0 && matrix[14] === -1)),
    `${model}: iris did not update with col3`);
    assert.deepEqual(holder.svgs, sprites);
    assert.equal(loads.length, assetLoads);
    holder.destroy();
  }
});

test('steady playback reuses colored textures and does not serialize filter settings', async () => {
  const config = appearance();
  config.parts.p3 = 3;
  config.colors = Object.fromEntries(Object.keys(config.colors).map((key) => [key, '#dd8844']));
  const holder = new FighterHolder(application(), config, { current: 1 });
  await holder.ready;
  for (let frame = 0; frame < 16; frame++) holder.setAnimation('fist', frame);
  const baked = colorBakes.length;
  const loaded = loads.length;
  const stringify = JSON.stringify;
  let serializations = 0;

  try {
    JSON.stringify = (...args) => { serializations++; return stringify(...args); };
    for (let frame = 0; frame < 160; frame++) holder.setAnimation('fist', frame % 16);
  } finally {
    JSON.stringify = stringify;
  }

  assert.equal(serializations, 0, 'Playback serialized static placement metadata');
  assert.equal(colorBakes.length, baked, 'Playback regenerated an unchanged colored texture');
  assert.equal(loads.length, loaded, 'Playback reloaded SVG assets');
  holder.destroy();
});

test('male set 4 includes shoulder pads only when clothing details are enabled', async () => {
  const visibleArt = (container) => container.visible
    ? [container.label, ...container.children.flatMap(visibleArt)] : [];

  for (const detail of [0, 1]) {
    const config = appearance();
    config.parts.p7 = 4;
    config.parts.p7b = 4;
    config.parts.p1 = detail;
    const holder = new FighterHolder(application(), config, { current: 1 });
    await holder.ready;

    for (const animation of ['idle', 'win']) {
      holder.setAnimation(animation, animation === 'win' ? 25 : 0);
      const visible = visibleArt(holder.container);

      // FFDec sprite 442, frame 2, is the broad shoulder pad in the report.
      // Check its SVG artwork, rather than an empty wrapper's visibility.
      for (const name of ['Symbol437', 'Symbol439', 'Symbol441']) {
        assert.equal(visible.includes(name), detail === 1,
          `${animation}: ${name} did not follow clothing detail selection`);
      }
    }

    holder.destroy();
  }
});

test('portrait outfits 6a/6b and 7a/7b render their distinct clothing details', async () => {
  const visibleArt = (container) => container.visible
    ? [container.label, ...container.children.flatMap(visibleArt)] : [];

  for (const model of ['male', 'female']) {
    for (const set of [5, 6]) {
      const variants = [];
      for (const detail of [0, 1]) {
        const config = appearance({ model });
        Object.assign(config.parts, { p7: set, p7b: set, p1: detail });
        const holder = new FighterHolder(application(), config, { current: 1 });
        await holder.ready;
        holder.setAnimation('idle');
        variants.push(visibleArt(holder.container));
        if (model === 'female' && set === 6) {
          const visible = (sprite) => sprite.visible && (!sprite.parent || visible(sprite.parent));
          assert.equal(holder.svgs.filter(sprite => sprite.label === 'Symbol466' && visible(sprite)).length,
            detail === 1 ? 2 : 0, 'Detailed female outfit 7 needs a blade on each forearm');
          if (detail === 1) {
            const bones = holder.svgs.filter(sprite => sprite.label === 'Symbol466' && visible(sprite))
              .map(sprite => {
                let parent = sprite.parent;
                while (parent && !['Symbol574', 'Symbol831', 'Symbol842'].includes(parent.label)) parent = parent.parent;
                return parent?.label;
              });
            assert.deepEqual(bones.sort(), ['Symbol574', 'Symbol842'], 'Blades must follow the forearm bones');
          }
        }
        holder.destroy();
      }
      assert.notDeepEqual(variants[0], variants[1], `${model} outfit ${set + 1} lost its details`);
    }
  }
});

test('body selection always wraps by the source timeline frame count', async () => {
  const visibleArt = (container) => container.visible
    ? [container.label, ...container.children.flatMap(visibleArt)] : [];
  const counts = [];

  for (const variation of [0, 1, 3]) {
    const config = appearance();
    config.parts.p7 = 5;
    config.parts.p1 = variation;
    const holder = new FighterHolder(application(), config, { current: 1 });
    await holder.ready;
    holder.setAnimation('idle');
    counts.push(visibleArt(holder.container).filter((label) => label === 'Symbol24').length);
    holder.destroy();
  }

  assert.ok(counts[0] > 0, 'Flash wrapping removed a one-frame sleeve');
  assert.deepEqual(counts, [counts[0], counts[0], counts[0]], 'A selector hid the one-frame sleeve');
});

test('male monk keeps all source frames available but loops at the authored jump', async () => {
  const app = application();
  const holder = new FighterHolder(app, appearance(), { current: 1 });
  await holder.ready;
  holder.setAnimation('monk', 57);
  app.ticker.tick();
  app.ticker.tick();
  assert.equal(holder.capturePlaybackFrame().frame, 6);

  holder.setAnimation('monk', 62);
  assert.equal(holder.capturePlaybackFrame().frame, 62, 'Manual inspection lost a source frame');
  holder.destroy();
});

test('furColor bakes only pet body textures and reuses them across poses', async () => {
  for (const [model, body] of [
    ['dog', [882, 884, 886, 888, 890, 892, 908]],
    ['bear', [919, 921, 923, 925, 927, 929, 931, 933]],
  ]) {
    const app = application();
    const config = appearance({
      type: 'pet', model, santaHat: true, furColor: '#32afe0',
      colorOffset: model === 'dog' ? { r: -82, g: -97, b: -82 } : undefined,
    });
    const start = colorBakes.length;
    const holder = new FighterHolder(app, config, { current: 1 });
    try {
      await holder.ready;
      const poses = [['trapped', 0], ['attack', 1], ['death', 8], ['idle', 0]];
      for (const [pose, frame] of poses) holder.setAnimation(pose, frame);
      const bakes = colorBakes.slice(start);
      assert.deepEqual(bakes.map(({ name }) => name).sort(), body.map((id) => 'Symbol' + id));
      const [matrix] = bakes[0].matrices;
      for (const [row, value] of [50, 175, 224].entries()) {
        const index = row * 5;
        const result = model === 'bear'
          ? 118 * matrix[index] + matrix[index + 2]
          : 255 * matrix[index + 1];
        assert.equal(Math.round(result), value);
      }
      const net = holder.container.getChildByLabel('Symbol512', true);
      assert.ok(net && !net.filters?.length);
      assert.ok(!holder.container.filters?.length);
      assert.ok(!holder.container.getChildByLabel('santaHat', true).filters?.length);
      const count = colorBakes.length;
      holder.setColors({ col3: '#abcdef' });
      for (const [pose, frame] of poses) holder.setAnimation(pose, frame);
      assert.equal(colorBakes.length, count);
    } finally { holder.destroy(); }
  }
});

test('pet hats follow the head and stay outside fur filters', async () => {
  for (const [model, label, colorOffset] of [
    ['dog', 'Symbol893'],
    ['dog', 'Symbol893', { r: -82, g: -97, b: -82 }],
    ['bear', 'Symbol934'],
  ]) {
    const holder = new FighterHolder(application(), appearance({
      type: 'pet', model, colorOffset, santaHat: true,
    }), { current: 1 }, 2);
    try {
      await holder.ready;
      const loaded = loads.length;
      holder.setAnimation('idle', 0);
      const head = holder.container.getChildByLabel(label, true);
      const hat = head.getChildByLabel('santaHat');
      assert.ok(hat instanceof pixi.Sprite);
      assert.ok(!head.filters?.length);
      if (model === 'dog') assert.ok(head.children.some((child) => child.filters?.length));
      for (const pose of ['run', 'attack', 'hit', 'idle']) {
        holder.setAnimation(pose, 0);
        assert.ok(head.visible);
        assert.equal(head.getChildByLabel('santaHat'), hat);
      }
      holder.setAnimation('death', 8);
      if (model === 'dog') {
        assert.equal(head.visible, false);
        const fallen = holder.container.getChildByLabel('Symbol909', true);
        assert.ok(fallen.visible);
        assert.ok(fallen.getChildByLabel('santaHat').scale.y < 0);
      } else {
        assert.ok(head.visible);
        assert.ok(hat.scale.x < 0);
      }
      assert.equal(loads.length, loaded);
    } finally { holder.destroy(); }
  }
});

test('Santa hat and hair clip follow the pooled head without reloading', async () => {
  for (const model of ['male', 'female']) {
    const app = application();
    // Use a distinct scale so earlier pet tests cannot warm this hat texture.
    const create = (santaHat) => new FighterHolder(app, appearance({ model, santaHat }), { current: 1 }, 1.375);
    const plain = create(false);
    await plain.ready;
    const before = loads.length;
    const holder = create(true);
    await holder.ready;
    try {
      holder.setAnimation('idle', 0);
      assert.equal(plain.container.getChildByLabel('santaHat', true), null);
      const hat = holder.container.getChildByLabel('santaHat', true);
      assert.ok(hat instanceof pixi.Sprite);
      if (model === 'male') assert.equal(loads.length, before + 1);
      const loaded = loads.length;
      const head = hat.parent;
      assert.equal(head.label, model === 'male' ? 'Symbol411' : 'Symbol807');
      const clip = head.children.find((child) => child.mask);
      const mask = clip.mask;
      assert.ok(mask instanceof pixi.Graphics);
      const hurt = model === 'male' ? 'hit-0' : 'hit';
      for (const animation of ['run', 'fist', hurt, 'idle']) {
        holder.setAnimation(animation, 0);
        assert.equal(head.visible, true);
        assert.equal(head.getChildByLabel('santaHat'), hat);
        assert.equal(clip.mask, mask);
      }
      assert.equal(loads.length, loaded);
    } finally {
      plain.destroy();
      holder.destroy();
    }
  }
});

test('destroy during loading does not attach a ticker later', async () => {
  let finish;
  pending = new Promise((resolve) => {
    finish = resolve;
  });
  const app = application(3);
  const holder = new FighterHolder(app, appearance(), { current: 1 }, 7);
  holder.destroy();
  finish();
  pending = null;
  await holder.ready;
  assert.equal(holder.loaded, false);
  assert.equal(app.ticker.handlers.size, 0);
});

// Fight ground offsets predate the generated SWF data and belong to the holder.
for (const [name, model, offset, scale] of [
  ['male', 'male', 0, 1], ['female', 'female', 0, 1],
  ['dog', 'dog', -11.2, 1], ['panther', 'dog', -11.2, 1.5],
  ['bear', 'bear', -32.5, 1], ['bear boss', 'bear', -32.5, 2.5],
]) for (const team of ['L', 'R']) {
  test(name + ' ' + team + ': artwork stays grounded above its shadow', async () => {
    const app = application();
    const holder = new FighterHolder(app, appearance({ model, team,
      type: model === 'male' || model === 'female' ? 'brute' : name === 'bear boss' ? 'boss' : 'pet',
    }), { current: 1 }, scale);
    await holder.ready;
    try {
      holder.container.position.set(123, 456);
      const render = holder.container.children.find(child => child !== holder.shadow);
      const animations = ['idle', 'run', 'arrive', 'death', 'idle'];
      if (model === 'dog' || model === 'bear') {
        animations.push('attack', 'hit', 'evade', 'grab', 'grabbed', 'trapped', 'idle');
      }
      for (const animation of animations) {
        holder.setAnimation(animation);
        holder.pause();
        holder.setColors({ col3: '#ffffff' });
        app.ticker.tick();
        holder.renderPlaybackFrame({ animation, frame: 1, airborne: false });
        assert.equal(render.y, offset * scale, animation + ': ground offset');
        assert.equal(holder.container.y, 456, 'Fight coordinates stay at ground level');
        assert.equal(holder.shadow.y, 0, 'Shadow stays at ground level');
        holder.container.sortChildren();
        assert.ok(holder.container.children.indexOf(holder.shadow)
          < holder.container.children.indexOf(render), 'Shadow draws behind artwork');
      }
      holder.setAirborn(true);
      holder.container.y -= 30;
      holder.shadow.y = 30;
      holder.setAnimation('idle');
      assert.equal(render.y, offset * scale, 'Airborne artwork keeps its local origin');
      assert.equal(holder.shadow.y, 30, 'Animation does not overwrite airborne shadow');
    } finally { holder.destroy(); }
  });
}
};
