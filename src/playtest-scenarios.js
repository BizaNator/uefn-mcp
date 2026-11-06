// Public local recipes. Questions go to hosted Jev; these rules remain executable code.
const n = instructions => ({ type: 'noul', instructions });
const b = instructions => ({ type: 'box', instructions });
const click = (box, presence) => ({ type: 'click', box, presence });
export const SCENARIO_NAMES = ['observe', 'interact', 'join_published'];

export function builtInScenario(name = 'observe', { target = 'the objective interaction', code, witness } = {}) {
  if (name === 'observe') return null;
  if (name === 'interact') return {
    name: `Interact: ${target}`.slice(0, 120), initial: 'interact', states: {
      interact: { questions: { available: n(`Is ${target} visibly available in @image:frame?`), button: b(`Where is the visible control for ${target} in @image:frame?`) }, rules: [{ when: { question: 'available', gte: 0.8 }, action: click('button', 'available'), next: 'verify' }] },
      verify: { questions: { completed: n(`Does @image:frame visibly show that ${target} completed?`) }, rules: [{ when: { question: 'completed', gte: 0.8 }, outcome: witness ? 'PASS' : 'OBSERVED', ...(witness ? { witness } : {}) }] },
    },
  };
  if (name === 'join_published') {
    if (typeof code !== 'string' || !/^\d{4}-\d{4}-\d{4}$/.test(code)) throw new Error('published_code_required');
    return { name: `Join published ${code}`, initial: 'search', states: {
      search: { questions: {
        field: n('Is the island-code search input field visible in @image:frame?'), field_box: b('Where is the island-code search input field in @image:frame?'),
        search: n('Is the Discover search button visible in @image:frame?'), search_box: b('Where is the Discover search button in @image:frame?'),
      }, rules: [
        { when: { question: 'field', gte: 0.85 }, action: click('field_box', 'field'), next: 'type_code' },
        { when: { question: 'search', gte: 0.85 }, action: click('search_box', 'search') },
      ] },
      type_code: { questions: { focused: n('Is the empty island-code search field focused with a caret in @image:frame?') }, rules: [{ when: { question: 'focused', gte: 0.85 }, action: { type: 'text', text: code }, next: 'submit' }] },
      submit: { questions: { correct: n(`Does the island-code field in @image:frame show exactly ${code}?`) }, rules: [{ when: { question: 'correct', gte: 0.9 }, action: { type: 'key', key: 'enter' }, next: 'select' }] },
      select: { questions: { result: n(`Is a search result for island code ${code} visible in @image:frame?`), result_box: b(`Where is the search result for island code ${code} in @image:frame?`) }, rules: [{ when: { question: 'result', gte: 0.85 }, action: click('result_box', 'result'), next: 'play' }] },
      play: { questions: { play: n('Is the selected island Play button visible in @image:frame?'), play_box: b('Where is the selected island Play button in @image:frame?'), loading: n('Does @image:frame show active matchmaking or an island loading screen?') }, rules: [
        { when: { question: 'loading', gte: 0.8 }, action: { type: 'wait', ms: 1000 }, next: 'arrival' },
        { when: { question: 'play', gte: 0.85 }, action: click('play_box', 'play'), next: 'arrival' },
      ] },
      arrival: { questions: { ingame: n('Does @image:frame show a controllable player inside an island with gameplay HUD rather than lobby or loading screen?'), loading: n('Does @image:frame show active matchmaking or an island loading screen?') }, rules: [
        { when: { question: 'ingame', gte: 0.9 }, outcome: witness ? 'PASS' : 'OBSERVED', ...(witness ? { witness } : {}) },
        { when: { question: 'loading', gte: 0.7 }, action: { type: 'wait', ms: 1000 } },
      ] },
    } };
  }
  throw new Error('unknown_playtest_scenario');
}
