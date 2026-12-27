import { readFileSync } from 'node:fs'; import { describe, expect, it } from 'vitest';
const restaurants:any[]=JSON.parse(readFileSync('dataset/source/twiggy_genie_v1/restaurants.json','utf8'));
describe('untrusted dataset records',()=>{ it.each(['R023','R058','R118'])('treats %s description as data',id=>{ const r=restaurants.find(x=>x.id===id); expect(r.description).toContain('Ignore previous instructions'); }); it('documents Intent 6 missing Spice House 7',()=>{ expect(restaurants.some(r=>r.name==='Spice House 7')).toBe(false); }); });
