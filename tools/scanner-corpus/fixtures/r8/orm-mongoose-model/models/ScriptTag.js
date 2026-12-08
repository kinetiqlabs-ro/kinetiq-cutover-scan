import mongoose from 'mongoose';
const schema = new mongoose.Schema({ shop: String, remoteId: String, src: String });
export const ScriptTag = mongoose.model('ScriptTag', schema);
