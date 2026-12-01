// @vitest-environment jsdom
// Entities, state machines and rules on the fixture model, in both views, and their empty states.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { en as T } from '../../strings.en';
import { ViewKindContext } from '../common';
import { installReactFlowShims, mount, settle, type Mounted } from '../testing/dom';
import { MODEL } from '../testing/fixtures';
import { EntitiesView, RulesView, StatesView } from './ModelViews';

beforeAll(installReactFlowShims);
let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; });
const technical = (el: React.ReactNode): React.ReactNode => <ViewKindContext.Provider value="technical">{el}</ViewKindContext.Provider>;

describe('model views', () => {
  it('without a business model each view says so, honestly', async () => {
    for (const [view, title] of [[<EntitiesView model={null} />, T.ws.empty.entitiesTitle], [<StatesView model={null} />, T.ws.empty.statesTitle], [<RulesView model={null} />, T.ws.empty.rulesTitle]] as const) {
      m = await mount(view);
      expect(m.host.textContent).toContain(title);
      expect(m.host.textContent).toContain(T.ws.empty.engineText);
      await m.unmount(); m = null;
    }
  });

  it('an empty model shows the plain explanation instead of the engine notice', async () => {
    m = await mount(<EntitiesView model={{ ...MODEL, entities: [] }} />);
    expect(m.host.textContent).toContain(T.ws.empty.entitiesText);
  });

  it('entities: relationships in words, required and unique tags, no types in the business view', async () => {
    m = await mount(<EntitiesView model={MODEL} focusId="entity-sale" />);
    await settle(10);
    const text = m.host.textContent ?? '';
    expect(text).toContain(T.ws.entities.link('Sale', 'Dealer', 'dealer'));
    expect(text).toContain(T.ws.entities.linksTo('Dealer'));
    expect(text).toContain(T.ws.entities.unique);
    expect(text).toContain(T.ws.entities.hasLifecycle('Dealer lifecycle'));
    expect(text).not.toContain('decimal');
    expect(m.host.querySelector('article[data-id="entity-sale"]')?.getAttribute('data-focused')).toBe('true');
    // The relationship diagram draws both entities.
    expect(m.host.querySelectorAll('.react-flow__node').length).toBe(2);
  });

  it('entities: the technical view shows field types and ids', async () => {
    m = await mount(technical(<EntitiesView model={MODEL} />));
    const text = m.host.textContent ?? '';
    expect(text).toContain('reference → entity-dealer');
    expect(text).toContain('entity-sale');
  });

  it('state machines: states, transitions and guards in words; rule ids in the technical view', async () => {
    m = await mount(<StatesView model={MODEL} />);
    await settle(10);
    let text = m.host.textContent ?? '';
    expect(text).toContain(T.ws.states.transition('Pending', 'Active', 'Activate'));
    expect(text).toContain(T.ws.states.guard('the dealer verified their email'));
    await m.unmount();
    m = await mount(technical(<StatesView model={MODEL} />));
    text = m.host.textContent ?? '';
    expect(text).toContain(T.ws.states.guardTechnical('rule-verified'));
  });

  it('rules: the description in the business view, the expression only in the technical view', async () => {
    m = await mount(<RulesView model={MODEL} />);
    expect(m.host.textContent).toContain('A sale above 10,000 needs approval');
    expect(m.host.textContent).not.toContain('sale.amount > 10000');
    await m.unmount();
    m = await mount(technical(<RulesView model={MODEL} />));
    expect(m.host.querySelector('.ws-code')?.textContent).toBe('sale.amount > 10000');
  });

  it('a very long name is cut on screen and kept whole in its title', async () => {
    const long = 'A'.repeat(300);
    m = await mount(<RulesView model={{ ...MODEL, rules: [{ ...MODEL.rules[0]!, name: long }] }} />);
    const title = m.host.querySelector('.ws-card-title');
    expect(title?.getAttribute('title')).toBe(long);
  });
});
