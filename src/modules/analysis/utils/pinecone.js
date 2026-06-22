const { Pinecone } = require('@pinecone-database/pinecone');

let _index = null;

function getPineconeIndex() {
  if (!_index) {
    const pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
    _index = pc.index(process.env.PINECONE_INDEX);
  }
  return _index;
}

async function queryKB(embedding, topK = 5) {
  const index = getPineconeIndex();
  const result = await index.query({ vector: embedding, topK, includeMetadata: true });
  return result.matches;
}

module.exports = { getPineconeIndex, queryKB };
