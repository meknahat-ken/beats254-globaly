// Runs every 5 minutes on the schedule in netlify.toml. Closes live bids at midnight (Nairobi time)
// and passes unpaid offers to the next highest bidder. Safe to run repeatedly.
const { connectLambda } = require('@netlify/blobs');
const api = require('./api');

exports.handler = async (event) => {
  connectLambda(event);
  await api.closeDueAuctions();
  return { statusCode: 200, body: 'Live bids checked' };
};
