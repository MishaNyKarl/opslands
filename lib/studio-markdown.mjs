import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({ html:false, breaks:true });
markdown.validateLink = url => /^https?:\/\//i.test(url);
markdown.renderer.rules.link_open = (tokens,index,options,env,renderer) => {
  tokens[index].attrSet('target','_blank');
  tokens[index].attrSet('rel','noopener noreferrer');
  return renderer.renderToken(tokens,index,options);
};
// A reply must never fetch a tracking pixel or a remote image.
markdown.renderer.rules.image = (tokens,index) => markdown.utils.escapeHtml(tokens[index].content);

export function formatReplies(result) {
  return { ...result, turns:result.turns.map(turn => ({
    ...turn, replyHtml:markdown.render(turn.reply)
  })) };
}
