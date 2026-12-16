/** File API ingress; source bytes stay in this browser's local store. */
export function chooseBrowserFiles(): Promise<File[]> {
  return new Promise(resolve=>{
    const input=document.createElement('input');
    input.type='file';input.multiple=true;input.hidden=true;
    input.accept='.gb,.gbk,.genbank,.fa,.fasta,.fna,.gff,.gff3';
    input.dataset.browserImport='true';
    const finish=(files:File[])=>{input.remove();resolve(files);};
    input.addEventListener('change',()=>finish(Array.from(input.files??[])),{once:true});
    input.addEventListener('cancel',()=>finish([]),{once:true});
    document.body.append(input);input.click();
  });
}

export async function readBrowserSources(files:File[]):Promise<Array<{sourceFileId:string;displayName:string;bytes:ArrayBuffer}>> {
  if(files.reduce((sum,file)=>sum+file.size,0)>100*1024*1024)throw Error('INPUT_SIZE_LIMIT');
  const sources=[];
  for(const [index,file]of files.entries())sources.push({sourceFileId:`browser-source-${index}`,displayName:file.name,bytes:await file.arrayBuffer()});
  return sources;
}
