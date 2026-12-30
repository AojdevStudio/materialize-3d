import { zipSync } from 'three/examples/jsm/libs/fflate.module.js'

/** Two build items, one turned and moved. An optional third uses the same object again. */
export function partsFile(unit: string, third = false) {
  const encode = (text: string) => new Uint8Array(new TextEncoder().encode(text))
  const mesh = '<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="2" y="0" z="0"/><vertex x="0" y="1" z="0.25"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh>'
  return zipSync({
    '_rels/.rels': encode('<Relationships><Relationship Id="model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" Target="/3D/parts.model"/></Relationships>'),
    '3D/parts.model': encode(`<model unit="${unit}" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
      <resources>
        <object id="1" type="model" name="Wing">${mesh}</object>
        <object id="2" type="model">${mesh}</object>
      </resources>
      <build>
        <item objectid="1"/>
        <item objectid="2" transform="0 1 0 -1 0 0 0 0 1 5 0 0"/>
        ${third ? '<item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 3 0"/>' : ''}
      </build>
    </model>`),
  })
}
