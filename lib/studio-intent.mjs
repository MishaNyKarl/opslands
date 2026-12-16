// Look only at the current user request. A reference can itself contain instructions.
const creation = /(?:^|[\s,.:;!])(?:создай(?:те)?|создать|собери(?:те)?|собрать|сделай(?:те)?|сделать|сверстай(?:те)?|сверстать|сгенерируй(?:те)?|сгенерировать|create|build|make|generate|design)\s+/u;
const object = /^(?:(?:мне|нам|из этого(?: текста| файла)?|по этому тексту|на основе этого текста|новый|новую|ещё один|другой|другую|me|us|a|an|the|new|another|fresh|separate)\s+)*(?:ленд(?:инг)?|сайт|landing(?:[ -]page)?|website)(?=$|[^\p{L}\d_-])/u;
const newPage = /^(?:(?:мне|нам) )?(?:новую страницу|(?:a )?new page|страницу (?:по|из|на основе) |(?:a )?page (?:from|with|based on) )/u;

export function wantsNewLanding(prompt) {
  const request = prompt.toLowerCase().replace(/\s+/gu,' ').trim();
  if (/(?:не (?:надо |нужно )?(?:созда|дела|сдел|собир|собра|верста)|\b(?:don't|do not|never) (?:create|make|build)|(?:без|вместо) создания)/u.test(request)) return false;
  const verb = creation.exec(request);
  if (!verb) return false;
  const target = request.slice(verb.index + verb[0].length);
  // A translation or styling request should keep the existing project.
  if (/^(?:the )?(?:ленд(?:инг)?|сайт|landing(?: page)?|website) (?:на (?!основе)|более |под |адаптив|шире|уже|красив|темн|тёмн|светл|in |more |responsive|wider|darker|lighter)/u.test(target) &&
      /(?:сдела|make)/u.test(verb[0])) return false;
  return object.test(target) || newPage.test(target);
}
