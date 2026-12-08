import gql from 'graphql-tag';
export const typeDefs = gql`
  type Query { settings: Settings }
  type Mutation { enableWidget(shop: String!): Boolean }
`;
export const resolvers = {
  Mutation: {
    async enableWidget(_, { shop }, { admin }) {
      await admin.graphql(`#graphql
        mutation addWidget($input: ScriptTagInput!) {
          scriptTagCreate(input: $input) { scriptTag { id } userErrors { message } }
        }`, { variables: { input: { src: 'https://cdn.example.com/w.js' } } });
      return true;
    },
  },
};
