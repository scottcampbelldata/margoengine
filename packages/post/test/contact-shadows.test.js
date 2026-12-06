import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTACT_CLEAR_SHARE, ContactShadows, contactLightShare } from '@margoengine/post/contact-shadows';

test('ContactShadows checks its options and needs a stack', () => {
  for (const bad of [{ distance: 0 }, { thickness: -1 }, { strength: 2 }, { steps: 0 }, { steps: 65 }, { steps: 1.5 }])
    assert.throws(() => new ContactShadows(bad), RangeError);
  assert.throws(() => new ContactShadows({ enabled: 1 }), TypeError);
  assert.throws(() => new ContactShadows().setup({ gpu: {} }), /PostStack/);
  const effect = new ContactShadows();
  effect.dispose();
  effect.dispose();
  assert.throws(() => effect.setup({ gpu: {} }), /disposed/);
});

test("a contact takes away only the light's direct share: none on a face turned from it, little under an overcast", () => {
  // Fauld's 95 percent overcast: the sun's beam 0.034 against a sky of 0.40 on the ground (Sky.irradiance). A contact
  // under it took 60 percent of the whole pixel, and on the crater's slopes turned from the 16 degree sun (no direct
  // light at all) the same, so the ground's facets showed as black polygons.
  assert.equal(contactLightShare(0.034, -0.3, 0.4), 0, 'a face turned from the light has no direct light to lose');
  assert.equal(contactLightShare(0.034, 0, 0.4), 0);
  assert.ok(contactLightShare(0.034, 0.9, 0.4) < 0.03, 'under the overcast a contact hardly shows');
  // A clear low sun on level ground: about half the light is direct; with no ambient known, a clear day's direct share
  // (Erbs, Klein and Duffie 1982: diffuse about 0.15 of the global light under a clear sky), so the default still shows.
  const clear = contactLightShare(5, Math.sin((16 * Math.PI) / 180), 0.4);
  assert.ok(clear > 0.45 && clear < 0.6, String(clear));
  assert.equal(contactLightShare(5, 0.5), CONTACT_CLEAR_SHARE);
  assert.equal(CONTACT_CLEAR_SHARE, 0.85);
  assert.equal(contactLightShare(5, -0.5), 0);
  // It falls as the ambient rises.
  assert.ok(
    contactLightShare(5, 0.5, 0.1) > contactLightShare(5, 0.5, 1) &&
      contactLightShare(5, 0.5, 1) > contactLightShare(5, 0.5, 10),
  );
  for (const ambient of [-1, Number.NaN, Infinity]) assert.throws(() => new ContactShadows({ ambient }), RangeError);
  assert.doesNotThrow(() => new ContactShadows({ ambient: () => 0.4 }));
});
