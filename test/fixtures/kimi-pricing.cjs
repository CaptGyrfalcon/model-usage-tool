// Minimal public price-data shapes, with no downloaded executable code.
const header = titles => 'columns:[' + titles.map(t => '{title:`' + t + '`,width:`10%`}').join(',') + '],rows:';
const row = cells => '[' + cells.map(v => '`' + v + '`').join(',') + ']';
const table = header(['Model', 'Unit', 'Cache Write Price (TTL 5min)', 'Cache Write Price (TTL 1h)', 'Cached Input Price', 'Input Price', 'Output Price', 'Context Window'])
  + '[' + row(['kimi-k3', '1M tokens', '$3.00', '$6.00', '$0.30', '$3.00', '$15.00', '1,048,576 tokens']) + ']'
  + header(['Model', 'Unit', 'Input Price (Cache Hit)', 'Input Price (Cache Miss)', 'Output Price', 'Context Window'])
  + '[' + [row(['kimi-k2.7-code', '1M tokens', '$0.19', '$0.95', '$4.00', '262,144 tokens']),
    row(['kimi-k2.7-code-highspeed', '1M tokens', '$0.38', '$1.90', '$8.00', '262,144 tokens']),
    row(['kimi-k2.6', '1M tokens', '$0.16', '$0.95', '$4.00', '262,144 tokens'])].join(',') + ']';
const membership = 'models:[{name:`K3.1 Pro`,prices:{input:{value:`¥13.00`},output:{value:`¥68.00`},cacheHit:{value:`¥1.30`},cacheWrite:{value:`¥13.00`}}}]'
  + 'models:[{name:`K3.1 Pro`,prices:{input:{value:`$2.00`},output:{value:`$10.00`},cacheHit:{value:`$0.20`},cacheWrite:{value:`$2.00`}}},'
  + '{name:`K3.1 Pro Highspeed`,prices:{input:{value:`$4.00`},output:{value:`$20.00`},cacheHit:{value:`$0.20`},cacheWrite:{value:`$4.00`}}}]';
module.exports = { table, membership };
